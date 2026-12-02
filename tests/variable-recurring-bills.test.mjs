import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {handleVariableRecurring,variableBillLedgerNote} from '../functions/api/variable-recurring.js'
import {buildVariableBillReview} from '../src/variable-recurring-display.js'
const migration=readFileSync(new URL('../migrations/0109_variable_recurring_bills.sql',import.meta.url),'utf8')
const origin='https://kakeibo.example'
const uuid='11111111-1111-4111-8111-111111111111'
const other='22222222-2222-4222-8222-222222222222'
function fixture(){
 const sql=new DatabaseSync(':memory:')
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,description TEXT);"+
  "CREATE TABLE entries(id INTEGER PRIMARY KEY,date TEXT,time TEXT,amount INTEGER,category TEXT,"+
  "merchant TEXT,note TEXT,raw TEXT,type TEXT,client_request_id TEXT UNIQUE,payment_source TEXT);")
 sql.exec(migration)
 const stmt=(query,args=[])=>({
  bind(...values){return stmt(query,values)},
  async first(){return sql.prepare(query).get(...args)||null},
  async all(){return {results:sql.prepare(query).all(...args)}},
  async run(){return {meta:{changes:sql.prepare(query).run(...args).changes}}},
  async execute(){
   if(/^\s*SELECT\b/i.test(query))return this.all()
   return this.run()
  }
 })
 const db={prepare:query=>stmt(query),async batch(queries){
  sql.exec('BEGIN')
  try{
   const results=[]
   for(const q of queries)results.push(await q.execute())
   sql.exec('COMMIT')
   return results
  }catch(e){sql.exec('ROLLBACK');throw e}
 }}
 const send=async (method,path,payload)=>{
  const headers=payload===undefined?{}:{'content-type':'application/json'}
  const req=new Request(origin+'/api/variable-recurring'+path,{method,headers,
   body:payload===undefined?undefined:JSON.stringify(payload)})
  const parts=new URL(req.url).pathname.slice('/api/'.length).split('/').filter(Boolean)
  const response=await handleVariableRecurring(req,db,parts)
  return {httpStatus:response.status,...await response.json()}
 }
 const plan=(id=uuid,overrides={})=>({id,name:'オクトパスエナジー',
  category:'光熱費',paymentSource:'現金',startMonth:'2026-11',intervalMonths:1,
  budgetJpy:null,enabled:true,...overrides})
 const bill=(periodMonth='2026-11',overrides={})=>({periodMonth,amountJpy:null,
  billDate:null,expenseDate:null,paidDate:null,serviceStart:null,serviceEnd:null,...overrides})
 return {sql,db,send,plan,bill}
}
test('draft variable bill has no ledger effect and does not require amount or payment date',async()=>{
 const f=fixture()
 assert.equal((await f.send('POST','',f.plan())).httpStatus,201)
 assert.equal((await f.send('POST','/'+uuid+'/bill',f.bill())).httpStatus,200)
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM entries').get().n,0)
 const list=await f.send('GET','')
 assert.equal(list.plans[0].budgetJpy,null)
 assert.equal(list.bills[0].status,'draft')
 assert.equal(list.bills[0].amountJpy,null)
 assert.equal((await f.send('POST','/'+uuid+'/confirm',{periodMonth:'2026-11'})).httpStatus,409)
})
test('review GET covers old posted periods and drafts beyond 800 recent bills without writing',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-02T03:00:00Z')})
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2016-01'}))
 await f.send('POST','',f.plan(other,{name:'停止した請求',startMonth:'2016-01'}))
 await f.send('PUT','/'+other,f.plan(other,{name:'停止した請求',startMonth:'2016-01',enabled:false}))
 const entry=f.sql.prepare("INSERT INTO entries(date,time,amount,category,merchant,note,raw,type,payment_source) "+
  "VALUES('2017-01-05','',100,'光熱費','履歴','','','expense','現金')").run().lastInsertRowid
 const insert=f.sql.prepare('INSERT INTO variable_recurring_bills '+
  '(plan_id,period_month,amount_jpy,expense_date,status,posted_entry_id,updated_at) VALUES(?,?,?,?,?,?,?)')
 insert.run(uuid,'2016-10',1987,'2017-01-05','draft',null,1)
 insert.run(uuid,'2017-01',2300,'2017-02-05','posted',entry,1)
 insert.run(uuid,'2016-11',2000,'2016-12-05','posted',entry,1)
 insert.run(uuid,'2099-12',2500,'2099-12-01','posted',entry,1)
 insert.run(other,'2016-12',1900,'2017-01-05','draft',null,1)
 insert.run(other,'2017-01',2100,'2017-02-05','posted',entry,1)
 // More than 800 newer records push the target's early posted/draft rows out
 // of the legacy response while keeping their real state in the database.
 for(let p=1;p<=9;p++){
  const pid=String(p).padStart(8,'0')+'-3333-4333-8333-'+String(p).padStart(12,'0')
  await f.send('POST','',f.plan(pid,{name:'請求 '+p,startMonth:'2016-01'}))
  for(let offset=0;offset<100;offset++){
   const date=new Date(Date.UTC(2018,8+offset,1)).toISOString().slice(0,7)
   insert.run(pid,date,100+p,date+'-01','posted',entry,1)
  }
 }
 const counts=()=>({
  plans:f.sql.prepare('SELECT COUNT(*) n FROM variable_recurring_plans').get().n,
  bills:f.sql.prepare('SELECT COUNT(*) n FROM variable_recurring_bills').get().n,
  drafts:f.sql.prepare("SELECT COUNT(*) n FROM variable_recurring_bills WHERE status='draft'").get().n,
  entries:f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n
 })
 const before=counts()
 const ordinary=await f.send('GET','')
 assert.equal(ordinary.httpStatus,200)
 assert.equal(ordinary.bills.length,800)
 assert.equal(ordinary.bills.some(b=>b.planId===uuid&&b.periodMonth==='2016-10'),false)
 assert.equal(ordinary.bills.some(b=>b.planId===uuid&&b.periodMonth==='2017-01'),false)
 assert.equal(Object.hasOwn(ordinary,'postedPeriods'),false)
 assert.equal(Object.hasOwn(ordinary,'reviewStartMonth'),false)
 const result=await f.send('GET','?review=1')
 assert.equal(result.httpStatus,200)
 assert.equal(result.reviewStartMonth,'2016-12')
 const oldDraft=result.bills.find(b=>b.planId===uuid&&b.periodMonth==='2016-10')
 assert.equal(oldDraft.amountJpy,1987)
 assert.equal(oldDraft.expenseDate,'2017-01-05')
 assert.equal(oldDraft.status,'draft')
 assert.equal(new Set(result.bills.map(b=>b.planId+':'+b.periodMonth)).size,result.bills.length)
 assert.deepEqual(result.postedPeriods.find(b=>b.planId===uuid&&b.periodMonth==='2017-01'),
  {planId:uuid,periodMonth:'2017-01',status:'posted'})
 assert.ok(result.postedPeriods.every(b=>Object.keys(b).sort().join(',')==='periodMonth,planId,status'))
 assert.equal(result.postedPeriods.some(b=>b.planId===uuid&&b.periodMonth==='2016-11'),false)
 assert.equal(result.postedPeriods.some(b=>b.periodMonth==='2099-12'),false)
 assert.equal(result.postedPeriods.some(b=>b.planId===other),false)
 const candidates=buildVariableBillReview(result.plans,[...result.bills,...result.postedPeriods],'2026-12-02')
 assert.equal(candidates.some(c=>c.plan.id===uuid&&c.periodMonth==='2017-01'),false)
 assert.equal(candidates.find(c=>c.plan.id===uuid&&c.periodMonth==='2016-10')?.status,'ready')
 assert.equal(candidates.some(c=>c.plan.id===other),false)
 assert.ok(candidates.every(c=>c.periodMonth<'2026-12'))
 assert.deepEqual(counts(),before)
 const ignoredFlag=await f.send('GET','?review=0')
 assert.equal(ignoredFlag.bills.length,800)
 assert.equal(Object.hasOwn(ignoredFlag,'postedPeriods'),false)
})
test('review status projection is limited to the same 150 displayed plans',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-02T03:00:00Z')})
 const f=fixture()
 const insertPlan=f.sql.prepare('INSERT INTO variable_recurring_plans '+
  '(id,name,category,payment_source,start_month,interval_months,enabled,created_at,updated_at) '+
  "VALUES(?,?,'光熱費','現金','2026-12',1,1,1,1)")
 const ids=[]
 for(let i=1;i<=151;i++){
  const pid=String(i).padStart(8,'0')+'-3333-4333-8333-'+String(i).padStart(12,'0')
  ids.push(pid)
  insertPlan.run(pid,'請求 '+String(i).padStart(3,'0'))
 }
 const entry=f.sql.prepare("INSERT INTO entries(date,amount,type) VALUES('2026-12-01',100,'expense')")
  .run().lastInsertRowid
 const insertBill=f.sql.prepare('INSERT INTO variable_recurring_bills '+
  '(plan_id,period_month,amount_jpy,status,posted_entry_id,updated_at) '+
  "VALUES(?,'2026-12',100,'posted',?,1)")
 insertBill.run(ids[0],entry)
 insertBill.run(ids[150],entry)
 const result=await f.send('GET','?review=1')
 assert.equal(result.httpStatus,200)
 assert.equal(result.plans.length,150)
 assert.equal(result.plans.some(p=>p.id===ids[150]),false)
 assert.deepEqual(result.postedPeriods,[{planId:ids[0],periodMonth:'2026-12',status:'posted'}])
 const candidates=buildVariableBillReview(result.plans,[...result.bills,...result.postedPeriods],'2026-12-02')
 assert.equal(candidates.length,0)
 assert.equal(candidates.some(c=>c.plan.id===ids[0]||c.plan.id===ids[150]),false)
})
test('explicit confirmation posts exactly once; replay never adds a second expense',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan())
 const due=f.bill('2026-11',{amountJpy:6800,billDate:'2026-11-02',
  expenseDate:'2026-11-05',paidDate:'2026-12-02',serviceStart:'2026-10-01',
  serviceEnd:'2026-10-31'})
 assert.equal((await f.send('POST','/'+uuid+'/bill',due)).ok,true)
 const first=await f.send('POST','/'+uuid+'/confirm',{periodMonth:'2026-11'})
 assert.equal(first.posted,true)
 const second=await f.send('POST','/'+uuid+'/confirm',{periodMonth:'2026-11'})
 assert.equal(second.alreadyPosted,true)
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM entries').get().n,1)
 assert.equal(f.sql.prepare('SELECT amount FROM entries').get().amount,6800)
 assert.equal(f.sql.prepare('SELECT note FROM entries').get().note,
  '変動固定費・対象月 2026-11 ／ 利用期間 2026/10/01〜2026/10/31')
 assert.equal((await f.send('POST','/'+uuid+'/bill',due)).httpStatus,409)
})
test('existing document/manual expense blocks duplicate; bimonthly cannot create off-cycle bill',async()=>{
 const f=fixture()
 const p=f.plan(other,{name:'東京都水道局',intervalMonths:2})
 await f.send('POST','',p)
 assert.equal((await f.send('POST','/'+other+'/bill',f.bill('2026-12'))).httpStatus,400)
 f.sql.prepare("INSERT INTO entries(date,time,amount,category,merchant,note,raw,type,payment_source) "+
 "VALUES('2026-11-08','',3100,'光熱費','東京都水道局','','','expense','現金')").run()
 await f.send('POST','/'+other+'/bill',f.bill('2026-11',
  {amountJpy:3100,expenseDate:'2026-11-05'}))
 const res=await f.send('POST','/'+other+'/confirm',{periodMonth:'2026-11'})
 assert.equal(res.httpStatus,409)
 assert.ok(res.conflictEntryId)
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM entries').get().n,1)
})
test('cannot change the cycle or anchor once a bill draft exists',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan())
 await f.send('POST','/'+uuid+'/bill',f.bill())
 assert.equal((await f.send('PUT','/'+uuid,f.plan(uuid,{intervalMonths:2}))).httpStatus,409)
 assert.equal((await f.send('PUT','/'+uuid,f.plan(uuid,{startMonth:'2026-10'}))).httpStatus,409)
})
test('the existing fixed-cost screen keeps its legacy posting path and embeds variable bills',()=>{
 const finance=readFileSync(new URL('../src/FinanceTools.vue',import.meta.url),'utf8')
 const editor=readFileSync(new URL('../src/VariableRecurringCosts.vue',import.meta.url),'utf8')
 const auth=readFileSync(new URL('../functions/api/[[path]].js',import.meta.url),'utf8')
 assert.match(finance,/<VariableRecurringCosts v-if="variableCostTabVisited" inline/)
 assert.match(finance,/id="recurring-cost-panel-variable"/)
 assert.match(editor,/確認して記帳/)
 assert.match(editor,/文書助手/)
 assert.match(auth,/handleVariableRecurring\(request,db,params\.path/)
})

test('variable-bill sheet omits invoice issue date and retains editable proposed ledger date',()=>{
 const ui=readFileSync(new URL('../src/VariableRecurringCosts.vue',import.meta.url),'utf8')
 assert.doesNotMatch(ui,/<label>請求書発行日/)
 assert.match(ui,/記帳日（カード立替日など・変更可能）/)
 assert.match(ui,/billDate:null,expenseDate:x\.expenseDate\|\|null/)
})

test('ledger note includes only explicitly supplied metering dates',()=>{
 const bill={service_start:'2026-10-16',service_end:'2026-11-15'}
 assert.equal(variableBillLedgerNote('2026-10',bill),
  '変動固定費・対象月 2026-10 ／ 利用期間 2026/10/16〜2026/11/15')
 assert.equal(variableBillLedgerNote('2026-10',{}),'変動固定費・対象月 2026-10')
 assert.equal(variableBillLedgerNote('2026-10',{service_start:'2026-10-16'}),
  '変動固定費・対象月 2026-10 ／ 利用開始 2026/10/16')
 assert.equal(variableBillLedgerNote('2026-10',{service_end:'2026-11-15'}),
  '変動固定費・対象月 2026-10 ／ 利用終了 2026/11/15')
})

test('midflight edited draft cannot be posted using stale values',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))
 await f.send('POST','/'+uuid+'/bill',f.bill('2026-10',{
  amountJpy:1800,expenseDate:'2026-11-19',serviceStart:'2026-10-01'
 }))
 const normalBatch=f.db.batch.bind(f.db)
 f.db.batch=async statements=>{
  f.sql.prepare("UPDATE variable_recurring_bills SET amount_jpy=2000,service_start='2026-10-02',updated_at=updated_at+1 WHERE plan_id=?")
   .run(uuid)
  return normalBatch(statements)
 }
 const res=await f.send('POST','/'+uuid+'/confirm',{periodMonth:'2026-10'})
 assert.equal(res.httpStatus,409)
 assert.equal(f.sql.prepare('SELECT count(*) n FROM entries').get().n,0)
 assert.equal(f.sql.prepare('SELECT status FROM variable_recurring_bills').get().status,'draft')
})

test('a concurrent manual expense blocks variable bill even after preflight',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))
 await f.send('POST','/'+uuid+'/bill',f.bill('2026-10',{
  amountJpy:1800,expenseDate:'2026-11-19'
 }))
 const normalBatch=f.db.batch.bind(f.db)
 f.db.batch=async statements=>{
  f.sql.prepare("INSERT INTO entries(date,time,amount,category,merchant,note,raw,type,payment_source) VALUES('2026-11-19','',1800,'光熱費','オクトパスエナジー','','','expense','現金')").run()
  return normalBatch(statements)
 }
 const res=await f.send('POST','/'+uuid+'/confirm',{periodMonth:'2026-10'})
 assert.equal(res.httpStatus,409)
 assert.equal(f.sql.prepare('SELECT count(*) n FROM entries').get().n,1)
 assert.equal(f.sql.prepare('SELECT status FROM variable_recurring_bills').get().status,'draft')
})

test('variable bill explains due-day 19:30 automatic posting',()=>{
 const ui=readFileSync(new URL('../src/VariableRecurringCosts.vue',import.meta.url),'utf8')
 assert.match(ui,/記帳日以降の19:30に自動記帳/)
 assert.match(ui,/自動記帳待ち/)
})

// Use the production posting endpoint itself, not a separate imitation.
import {postDueVariableRecurring} from '../functions/api/variable-recurring-auto.js'

test('evening Cron posts a due variable draft once with its latest edited amount',async()=>{
 const f=fixture()
 assert.equal((await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))).httpStatus,201)
 const draft=f.bill('2026-10',{amountJpy:1987,expenseDate:'2026-11-27',
  serviceStart:'2026-10-16',serviceEnd:'2026-11-15'})
 await f.send('POST','/'+uuid+'/bill',draft)
 let result=await postDueVariableRecurring(f.db,{today:'2026-11-26'})
 assert.deepEqual(result,{checked:0,created:0,skipped:0,failed:0})
 // Change amount before due date; it is not an obstacle to automatic posting.
 await f.send('POST','/'+uuid+'/bill',{...draft,amountJpy:2000})
 result=await postDueVariableRecurring(f.db,{today:'2026-11-27'})
 assert.deepEqual(result,{checked:1,created:1,skipped:0,failed:0})
 const row=f.sql.prepare('SELECT date,amount,note FROM entries').get()
 assert.equal(row.amount,2000)
 assert.equal(row.date,'2026-11-27')
 assert.equal(row.note,'変動固定費・対象月 2026-10 ／ 利用期間 2026/10/16〜2026/11/15')
 assert.deepEqual(await postDueVariableRecurring(f.db,{today:'2026-11-27'}),
  {checked:0,created:0,skipped:0,failed:0})
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,1)
})

test('changing posting date postpones Cron and a prior manual post remains untouched',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))
 const draft=f.bill('2026-10',{amountJpy:1987,expenseDate:'2026-11-27'})
 await f.send('POST','/'+uuid+'/bill',draft)
 await f.send('POST','/'+uuid+'/bill',{...draft,expenseDate:'2026-11-29'})
 assert.equal((await postDueVariableRecurring(f.db,{today:'2026-11-27'})).checked,0)
 // User confirms on the rescheduled date before 19:30.
 const request=new Request(origin+'/api/variable-recurring/'+uuid+'/confirm',{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({periodMonth:'2026-10'})
 })
 const confirmed=await handleVariableRecurring(request,f.db,
  ['variable-recurring',uuid,'confirm'],{scheduledToday:'2026-11-29'})
 assert.equal((await confirmed.json()).posted,true)
 assert.equal((await postDueVariableRecurring(f.db,{today:'2026-11-29'})).checked,0)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,1)
})

test('duplicate manual transaction blocks automatic posting without changing the draft',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))
 await f.send('POST','/'+uuid+'/bill',f.bill('2026-10',{amountJpy:1987,expenseDate:'2026-11-27'}))
 f.sql.prepare("INSERT INTO entries(date,time,amount,category,merchant,note,raw,type,payment_source) "+
  "VALUES('2026-11-27','',1987,'光熱費','オクトパスエナジー','','','expense','現金')").run()
 const result=await postDueVariableRecurring(f.db,{today:'2026-11-27'})
 assert.deepEqual(result,{checked:1,created:0,skipped:1,failed:0,blocked:1})
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,1)
 assert.equal(f.sql.prepare('SELECT status FROM variable_recurring_bills').get().status,'draft')
})

test('existing evening Cron processes more than 40 due bills without silently starving the tail',async()=>{
 const f=fixture()
 for(let i=1;i<=45;i++){
  const id=String(i).padStart(8,'0')+'-1111-4111-8111-'+String(i).padStart(12,'0')
  assert.equal((await f.send('POST','',f.plan(id,{
    name:'独立した請求 '+i,startMonth:'2026-10'
  }))).httpStatus,201)
  assert.equal((await f.send('POST','/'+id+'/bill',f.bill('2026-11',{
    amountJpy:100+i,expenseDate:'2026-11-19'
  }))).httpStatus,200)
 }
 const r=await postDueVariableRecurring(f.db,{today:'2026-11-19'})
 assert.deepEqual(r,{checked:45,created:45,skipped:0,failed:0})
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM entries').get().n,45)
 assert.deepEqual(await postDueVariableRecurring(f.db,{today:'2026-11-19'}),
  {checked:0,created:0,skipped:0,failed:0})
})
test('empty amount or paused plan never auto-posts',async()=>{
 const f=fixture()
 await f.send('POST','',f.plan(uuid,{startMonth:'2026-10'}))
 await f.send('POST','/'+uuid+'/bill',f.bill('2026-10',{amountJpy:null,expenseDate:'2026-11-27'}))
 assert.equal((await postDueVariableRecurring(f.db,{today:'2026-11-27'})).checked,0)
 await f.send('POST','/'+uuid+'/bill',f.bill('2026-10',{amountJpy:1987,expenseDate:'2026-11-27'}))
 await f.send('PUT','/'+uuid,f.plan(uuid,{startMonth:'2026-10',enabled:false}))
 assert.equal((await postDueVariableRecurring(f.db,{today:'2026-11-27'})).checked,0)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,0)
})

test('variable bill amount uses the fixed-cost money control without forcing drafts to have an amount',()=>{
 const billUi=readFileSync(new URL('../src/VariableRecurringCosts.vue',import.meta.url),'utf8')
 const shared=readFileSync(new URL('../src/AmountInput.vue',import.meta.url),'utf8')
 assert.match(billUi,/import AmountInput from '\.\/AmountInput\.vue'/)
 assert.match(billUi,/<AmountInput v-model="invoiceAmount" :required="false" input-label="実際の請求額（円）"\/>/)
 assert.match(billUi,/invoice\.value\.amountJpy=value===0\?'':value/)
 assert.match(billUi,/Number\(invoice\.value\.amountJpy\)<=10000000/)
 assert.doesNotMatch(billUi,/v-model="invoice\.amountJpy" type="number"/)
 assert.match(shared,/required: \{ type: Boolean, default: true \}/)
 assert.match(shared,/:required="required"/)
 assert.match(shared,/class="money-tools-trigger"/)
})
