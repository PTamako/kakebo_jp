// Keep the newest unconfirmed bill visible, including previous service months.
// Confirmed history remains in the ledger; without drafts, show the current cycle.
export function selectPendingBill(plan,bills){
 if(!plan||!Array.isArray(bills))return null
 return bills.reduce((latest,bill)=>{
  if(bill.planId!==plan.id||bill.status!=='draft')return latest
  return !latest||bill.periodMonth>latest.periodMonth?bill:latest
 },null)
}

const validMonth=value=>typeof value==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value)
const monthIndex=value=>Number(value.slice(0,4))*12+Number(value.slice(5,7))-1
const monthAt=index=>Math.floor(index/12)+'-'+String(index%12+1).padStart(2,'0')
function validDate(value){
 if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false
 const time=Date.parse(value+'T00:00:00Z')
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value
}
function reviewStatus(bill,today){
 if(!bill)return 'missing'
 if(!Number.isSafeInteger(bill.amountJpy)||bill.amountJpy<1||bill.amountJpy>10000000||
    !validDate(bill.expenseDate))return 'incomplete'
 return bill.expenseDate<=today?'ready':'scheduled'
}

// Review the 120 completed service months; current and future months belong to the registered plan.
export function variableBillReviewStartMonth(today){
 if(!validDate(today))return null
 return monthAt(Math.max(2000*12,monthIndex(today.slice(0,7))-120))
}

// The registered plan defaults to the current cycle, or the next valid cycle
// when the plan is not due this month. Existing drafts cannot override this.
export function registeredVariableBillPeriod(plan,today){
 if(!plan||!validMonth(plan.startMonth)||![1,2,3,6,12].includes(plan.intervalMonths)||!validDate(today))return null
 const start=monthIndex(plan.startMonth),current=monthIndex(today.slice(0,7))
 const index=start+Math.max(0,Math.ceil((current-start)/plan.intervalMonths))*plan.intervalMonths
 const period=monthAt(index)
 return validMonth(period)?period:null
}

// Review only past unposted service periods, including periods without a saved bill.
// The caller supplies the Japan-local date, all drafts, and posted status within
// the review window. Older saved drafts remain visible outside that window.
// Missing amounts remain unknown: a reference budget must never become a charge.
export function buildVariableBillReview(plans,bills,today){
 if(!Array.isArray(plans)||!Array.isArray(bills)||!validDate(today))return []
 const currentMonth=monthIndex(today.slice(0,7))
 const reviewStart=monthIndex(variableBillReviewStartMonth(today))
 const activePlans=new Map()
 for(const plan of plans){
  if(!plan||plan.enabled!==true||typeof plan.id!=='string'||!plan.id.trim()||
     !validMonth(plan.startMonth)||![1,2,3,6,12].includes(plan.intervalMonths)||
     activePlans.has(plan.id))continue
  activePlans.set(plan.id,plan)
 }
 const saved=new Map()
 for(const bill of bills){
  const plan=activePlans.get(bill?.planId)
  if(!plan||!validMonth(bill.periodMonth)||monthIndex(bill.periodMonth)>=currentMonth||
     !['draft','posted'].includes(bill.status))continue
  const distance=monthIndex(bill.periodMonth)-monthIndex(plan.startMonth)
  if(distance<0||distance%plan.intervalMonths!==0)continue
  const key=plan.id+':'+bill.periodMonth
  // A posted record is authoritative even if a malformed response duplicates it.
  if(!saved.has(key)||bill.status==='posted')saved.set(key,bill)
 }
 const review=new Map()
 function addPeriod(plan,periodMonth){
  const key=plan.id+':'+periodMonth,bill=saved.get(key)||null
  if(bill?.status==='posted')return
  review.set(key,{key,plan,periodMonth,bill,status:reviewStatus(bill,today)})
 }
 for(const plan of activePlans.values()){
  const start=monthIndex(plan.startMonth)
  const first=start+Math.max(0,Math.ceil((reviewStart-start)/plan.intervalMonths))*plan.intervalMonths
  // Generate at most 120 service periods per plan, aligned to its original cycle.
  for(let index=first;index<currentMonth;index+=plan.intervalMonths)
   addPeriod(plan,monthAt(index))
 }
 // Preserve saved historical drafts even before the bounded generation window.
 // Current and future drafts remain accessible from the registered plan editor.
 for(const bill of saved.values()){
  if(bill.status==='draft')addPeriod(activePlans.get(bill.planId),bill.periodMonth)
 }
 return [...review.values()].sort((a,b)=>a.periodMonth.localeCompare(b.periodMonth)||
  String(a.plan.name||'').localeCompare(String(b.plan.name||''),'ja')||
  a.plan.id.localeCompare(b.plan.id))
}
