// Calendar dates are JST ledger dates, not browser-local instants.
// Both boundaries are inclusive; short months clamp configured anchor days.
export const ALERT_PERIOD_TYPES=['yearly','monthly','billing','custom']
export const validAlertDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number(value.slice(0,4))>=1&&Number(value.slice(0,4))<=9998&&
 !Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value
export const addAlertDays=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const monthAt=(year,month,offset=0)=>{
 const d=new Date(0);d.setUTCFullYear(year,month-1+offset,1)
 return [d.getUTCFullYear(),d.getUTCMonth()+1]
}
const anchor=(year,month,day)=>{
 if(year<1||year>9999)return null
 const last=new Date(0);last.setUTCFullYear(year,month,0)
 const date=new Date(0);date.setUTCFullYear(year,month-1,Math.min(day,last.getUTCDate()))
 return date.toISOString().slice(0,10)
}
const range=(start,end)=>validAlertDate(start)&&validAlertDate(end)&&start<=end?{start,end}:null
export function cardAlertPeriod(day,rule,closingDay=0){
 if(!validAlertDate(day)||!rule)return null
 const year=Number(day.slice(0,4)),month=Number(day.slice(5,7))
 const kind=rule.periodType??'yearly'
 if(kind==='custom')return range(rule.startDate,rule.endDate)
 if(kind==='yearly'){
  const m=rule.cycleStartMonth,d=rule.cycleStartDay
  if(!Number.isInteger(m)||m<1||m>12||!Number.isInteger(d)||d<1||
   d>[31,29,31,30,31,30,31,31,30,31,30,31][m-1])return null
  const y=day<anchor(year,m,d)?year-1:year
  const start=anchor(y,m,d),next=anchor(y+1,m,d)
  return start&&next?range(start,addAlertDays(next,-1)):null
 }
 if(kind==='monthly'){
  const d=rule.cycleStartDay
  if(!Number.isInteger(d)||d<1||d>31)return null
  const [y,m]=monthAt(year,month,day<anchor(year,month,d)?-1:0)
  const [ny,nm]=monthAt(y,m,1)
  const start=anchor(y,m,d),next=anchor(ny,nm,d)
  return start&&next?range(start,addAlertDays(next,-1)):null
 }
 if(kind==='billing'){
  const d=closingDay==null||closingDay===0||closingDay==='末日'?31:Number(closingDay)
  if(!Number.isInteger(d)||d<1||d>31)return null
  const [y,m]=monthAt(year,month,day>anchor(year,month,d)?1:0)
  const [py,pm]=monthAt(y,m,-1)
  const previous=anchor(py,pm,d),end=anchor(y,m,d)
  return previous&&end?range(addAlertDays(previous,1),end):null
 }
 return null
}
export const ALERT_COMPLETION_GRACE_DAYS=7
// Include the just-completed period for lower-threshold evaluation and
// quiet-hour retries; do not revive old promotions or count future entries.
export function cardAlertSnapshotPeriods(day,rule,closingDay=0){
 const period=cardAlertPeriod(day,rule,closingDay)
 if(!period)return []
 if((rule.periodType??'yearly')==='custom')
  return day>=period.start&&day<=addAlertDays(period.end,ALERT_COMPLETION_GRACE_DAYS)?[period]:[]
 const previous=cardAlertPeriod(addAlertDays(period.start,-1),rule,closingDay)
 return [period,...(previous&&day<=addAlertDays(previous.end,ALERT_COMPLETION_GRACE_DAYS)?[previous]:[])]
}
// Historical totals can be recomputed from the ledger; retain closed custom
// ranges and the most recent recurring periods without duplicating ledger rows.
export function cardAlertHistoryPeriods(day,rule,closingDay=0,limit=12){
 const current=cardAlertPeriod(day,rule,closingDay)
 if(!current||day<current.start)return []
 if((rule.periodType??'yearly')==='custom')return [current]
 const result=[current]
 while(result.length<limit){
  const previous=cardAlertPeriod(addAlertDays(result.at(-1).start,-1),rule,closingDay)
  if(!previous)break
  result.push(previous)
 }
 return result
}
