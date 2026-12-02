import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {selectPendingBill,buildVariableBillReview,variableBillReviewStartMonth,registeredVariableBillPeriod} from '../src/variable-recurring-display.js'
const plan={id:'octopus',startMonth:'2026-10',intervalMonths:1}
const draft=(periodMonth,amountJpy)=>({planId:'octopus',periodMonth,amountJpy,status:'draft'})
test('synced October draft remains visible in November',()=>{
 assert.deepEqual(selectPendingBill(plan,[draft('2026-10',1987)]),draft('2026-10',1987))
})
test('latest outstanding draft wins over posted bills and other plans',()=>{
 const bills=[draft('2026-09',1000),draft('2026-10',1987),
  {planId:'octopus',periodMonth:'2026-11',amountJpy:1990,status:'posted'},
  {planId:'other',periodMonth:'2026-12',amountJpy:900,status:'draft'}]
 assert.deepEqual(selectPendingBill(plan,bills),draft('2026-10',1987))
 assert.equal(selectPendingBill(plan,bills.filter(b=>b.status==='posted')),null)
})
test('registered card defaults to the current or next cycle, while historical review opens its selected period',()=>{
 const component=readFileSync(new URL('../src/VariableRecurringCosts.vue',import.meta.url),'utf8')
 assert.match(component,/const displayedPeriod=p=>registeredVariableBillPeriod\(p,today\(\)\)\|\|p\.startMonth/)
 assert.match(component,/(?:const periodMonth=|function openBill\(p,\s*periodMonth=)displayedPeriod\(p\)/)
 assert.match(component,/<span class="plan-month">\{\{displayedPeriod\(p\)\}\}/)
})

const activePlan={...plan,name:'電気',enabled:true,budgetJpy:5000}
const review=(plans=[activePlan],bills=[],today='2026-12-02')=>buildVariableBillReview(plans,bills,today)
test('unposted review includes every missing cycle and preserves unknown amounts',()=>{
 const rows=review()
 assert.deepEqual(rows.map(({periodMonth,status,bill})=>({periodMonth,status,bill})),[
  {periodMonth:'2026-10',status:'missing',bill:null},
  {periodMonth:'2026-11',status:'missing',bill:null}
 ])
 assert.equal(new Set(rows.map(row=>row.key)).size,2)
 assert.ok(rows.every(row=>!Object.hasOwn(row,'amountJpy')))
})
test('review follows two-month and yearly cycles across year boundaries',()=>{
 const water={...activePlan,id:'water',startMonth:'2025-11',intervalMonths:2}
 const annual={...activePlan,id:'annual',startMonth:'2024-12',intervalMonths:12}
 const rows=review([water,annual],[],'2026-03-01')
 assert.deepEqual(rows.filter(row=>row.plan.id==='water').map(row=>row.periodMonth),
  ['2025-11','2026-01'])
 assert.deepEqual(rows.filter(row=>row.plan.id==='annual').map(row=>row.periodMonth),
  ['2024-12','2025-12'])
})
test('review retains all drafts and excludes posted periods even with duplicate rows',()=>{
 const older={...draft('2026-10',1987),expenseDate:'2026-11-05'}
 const newer={...draft('2026-11',2200),expenseDate:'2026-12-02'}
 const posted={...draft('2026-09',2500),status:'posted'}
 const earlyPlan={...activePlan,startMonth:'2026-09'}
 for(const duplicates of [[posted,draft('2026-09',2500)],[draft('2026-09',2500),posted]]){
  const rows=review([earlyPlan],[newer,...duplicates,older,older])
  assert.deepEqual(rows.map(row=>[row.periodMonth,row.status]),[
   ['2026-10','ready'],['2026-11','ready']
  ])
  assert.equal(rows[0].bill,older)
  assert.equal(rows[1].bill,newer)
 }
})
test('stopped plans and all current/future periods are excluded even when saved as drafts',()=>{
 const future={...activePlan,id:'future',startMonth:'2027-01'}
 const stopped={...activePlan,id:'stopped',enabled:false}
 const futureBill={planId:'future',periodMonth:'2027-01',amountJpy:100,expenseDate:'2026-12-03',status:'draft'}
 assert.deepEqual(review([future,stopped],[{...futureBill,planId:'stopped'}]),[])
 assert.deepEqual(review([future,stopped],[futureBill,{...futureBill,planId:'stopped'}]),[])
 const current={...activePlan,startMonth:'2026-12'}
 assert.deepEqual(review([current],[{...draft('2026-12',100),expenseDate:'2026-12-01'},
  {...draft('2027-01',100),expenseDate:'2026-12-01'}]),[])
})
test('review classifies dates against the supplied local day and validates actual amounts',()=>{
 const values=[
  [null,'2026-12-02','incomplete'],[0,'2026-12-02','incomplete'],
  [-1,'2026-12-02','incomplete'],[1.5,'2026-12-02','incomplete'],
  [10000001,'2026-12-02','incomplete'],['100','2026-12-02','incomplete'],
  [100,null,'incomplete'],[100,'2026-02-30','incomplete'],
  [100,'2026-12-01','ready'],[100,'2026-12-02','ready'],
  [100,'2026-12-03','scheduled'],[10000000,'2026-12-02','ready']
 ]
 for(const [amountJpy,expenseDate,status] of values){
  const rows=review([{...activePlan,startMonth:'2026-11'}],[{...draft('2026-11',amountJpy),expenseDate}])
  assert.equal(rows[0].status,status,JSON.stringify({amountJpy,expenseDate}))
 }
})
test('review ignores off-cycle, invalid and unrelated drafts without mutating inputs',()=>{
 const water={...activePlan,startMonth:'2026-10',intervalMonths:2}
 const bills=[
  draft('2026-09',1200),draft('2026-11',1200),draft('2027-01',1200),
  draft('2026-13',1200),draft('2100-02',1200),
  {...draft('2026-12',1200),planId:'other'},null,
  {...draft('2027-02',1987),expenseDate:'2027-03-02'}
 ]
 const snapshot=structuredClone({plans:[water],bills})
 const rows=review([water],bills)
 assert.deepEqual(rows.map(row=>[row.periodMonth,row.status]),[
  ['2026-10','missing']
 ])
 assert.deepEqual({plans:[water],bills},snapshot)
 assert.equal(rows[0].bill,null)
})
test('review has deterministic month/name/id ordering and deduplicates plans',()=>{
 const a={...activePlan,id:'a',name:'A',startMonth:'2026-11'}
 const b={...a,id:'b',name:'B'}
 const c={...a,id:'c'}
 const expected=['a:2026-11','c:2026-11','b:2026-11']
 assert.deepEqual(review([b,c,a,a]).map(row=>row.key),expected)
 assert.deepEqual(review([a,b,c]).map(row=>row.key),expected)
})
test('invalid inputs are rejected and valid historical ranges remain bounded',()=>{
 for(const args of [[null,[],'2026-12-02'],[[],null,'2026-12-02'],[[activePlan],[],'2026-02-30'],[[activePlan],[],undefined]])
  assert.deepEqual(buildVariableBillReview(...args),[])
 const invalid=[null,{}, {...activePlan,enabled:false}, {...activePlan,enabled:'false'},
  {...activePlan,startMonth:'1999-12'}, {...activePlan,startMonth:'2100-01'},
  {...activePlan,startMonth:'2026-00'}, {...activePlan,intervalMonths:0},
  {...activePlan,intervalMonths:1.5}, {...activePlan,intervalMonths:'1'}, {...activePlan,id:''}]
 assert.deepEqual(review(invalid),[])
 const rows=review([{...activePlan,startMonth:'2000-01'}],[],'2099-12-31')
 assert.equal(rows.length,120)
 assert.equal(rows[0].periodMonth,'2089-12')
 assert.equal(rows.at(-1).periodMonth,'2099-11')
})
test('review cutoff is shared, inclusive, validated and bounded by supported years',()=>{
 assert.equal(variableBillReviewStartMonth('2026-12-02'),'2016-12')
 assert.equal(variableBillReviewStartMonth('2027-01-01'),'2017-01')
 assert.equal(variableBillReviewStartMonth('2000-01-01'),'2000-01')
 assert.equal(variableBillReviewStartMonth('2024-02-29'),'2014-02')
 assert.equal(variableBillReviewStartMonth('2026-02-29'),null)
 assert.equal(variableBillReviewStartMonth(undefined),null)
})
test('bounded missing cycles stay aligned while older saved drafts remain visible',()=>{
 const water={...activePlan,startMonth:'2000-02',intervalMonths:2}
 const old={...draft('2000-02',1987),expenseDate:'2000-03-05'}
 const rows=review([water],[old])
 assert.equal(rows[0].periodMonth,'2000-02')
 assert.equal(rows[0].status,'ready')
 assert.equal(rows[0].bill,old)
 assert.equal(rows[1].periodMonth,'2016-12')
 assert.equal(rows.at(-1).periodMonth,'2026-10')
 assert.equal(rows.length,61)
})

test('registered plan uses current month even when historical or future drafts exist; off-cycle uses next valid period',()=>{
 assert.equal(registeredVariableBillPeriod(activePlan,'2026-12-02'),'2026-12')
 const water={...activePlan,startMonth:'2026-11',intervalMonths:2}
 assert.equal(registeredVariableBillPeriod(water,'2026-12-02'),'2027-01')
 assert.equal(registeredVariableBillPeriod(water,'2027-01-01'),'2027-01')
 assert.equal(registeredVariableBillPeriod({...water,startMonth:'2027-05'},'2026-12-02'),'2027-05')
 assert.equal(registeredVariableBillPeriod({...water,intervalMonths:0},'2026-12-02'),null)
 const annual={...activePlan,startMonth:'2026-12',intervalMonths:12}
 assert.equal(registeredVariableBillPeriod(annual,'2027-01-01'),'2027-12')
})
test('month rollover admits the previous month exactly once, independent of scheduled booking date',()=>{
 const current={...draft('2026-12',1987),expenseDate:'2027-01-10'}
 const future={...draft('2027-01',2222),expenseDate:'2026-12-01'}
 assert.deepEqual(review([activePlan],[current,future],'2026-12-31').map(r=>r.periodMonth),['2026-10','2026-11'])
 const rows=review([activePlan],[current,future],'2027-01-01')
 assert.deepEqual(rows.map(r=>r.periodMonth),['2026-10','2026-11','2026-12'])
 assert.equal(rows.at(-1).status,'scheduled')
 assert.deepEqual(review([{...activePlan,startMonth:'2000-01'}],[],'2000-01-01'),[])
})
