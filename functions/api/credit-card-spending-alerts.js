// Owner-only credit-card spending alerts and private HomeFlow projection.
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}})
const amountOK=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000
const dateOK=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&
 !Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v
const validAnchor=(month,day)=>Number.isInteger(month)&&month>=1&&month<=12&&
 Number.isInteger(day)&&day>=1&&day<=31&&day<=new Date(Date.UTC(2024,month,0)).getUTCDate()
const anchorDate=(year,month,day)=>new Date(Date.UTC(year,month-1,
 Math.min(day,new Date(Date.UTC(year,month,0)).getUTCDate()))).toISOString().slice(0,10)
const addDays=(value,n)=>new Date(Date.parse(value+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
export function cardSpendingPeriod(day,month,startDay){
 if(!dateOK(day)||!validAnchor(month,startDay))return null
 const year=Number(day.slice(0,4)),md=day.slice(5)
 let startYear=year
 if(md<anchorDate(year,month,startDay).slice(5))startYear--
 const start=anchorDate(startYear,month,startDay)
 const nextStart=anchorDate(startYear+1,month,startDay)
 return {start,end:addDays(nextStart,-1)}
}
export function validCreditCardAlertSettings(value){
 return value&&typeof value.enabled==='boolean'&&
  typeof value.lowerEnabled==='boolean'&&typeof value.upperEnabled==='boolean'&&
  (!value.lowerEnabled||(amountOK(value.lowerThresholdJpy)&&value.lowerThresholdJpy>0))&&
  (!value.upperEnabled||(amountOK(value.upperThresholdJpy)&&value.upperThresholdJpy>0))&&
  (value.lowerEnabled||value.upperEnabled?value.enabled===true:value.enabled===false)&&
  (!value.lowerEnabled||!value.upperEnabled||value.lowerThresholdJpy<value.upperThresholdJpy)&&
  validAnchor(value.cycleStartMonth,value.cycleStartDay)
}
export async function handleCreditCardAlertSettings(db,request,method,ownerProof){
 if(!ownerProof?.verified||!ownerProof.userId||!ownerProof.householdId)
  return json({error:'HOMEFLOW_OWNER_REQUIRED'},403)
 const userId=ownerProof.userId,householdId=ownerProof.householdId
 const url=new URL(request.url)
 if(method==='GET'){
  const name=(url.searchParams.get('name')||'').trim()
  if(!name||name.length>80)return json({error:'invalid_card'},400)
  const card=await db.prepare("SELECT name FROM payment_sources WHERE name=?1 AND source_type='standard' AND COALESCE(stat_group,'card')='card' AND is_archived=0").bind(name).first()
  if(!card)return json({error:'credit_card_not_found'},404)
  const row=await db.prepare(`SELECT enabled,lower_enabled,lower_threshold_jpy,upper_enabled,
   upper_threshold_jpy,cycle_start_month,cycle_start_day,version
   FROM credit_card_spending_alert_settings
   WHERE payment_source=?1 AND household_id=?2 AND owner_user_id=?3`)
   .bind(name,householdId,userId).first()
  return json(row?{
   name,enabled:!!row.enabled,lowerEnabled:!!row.lower_enabled,
   lowerThresholdJpy:row.lower_threshold_jpy,upperEnabled:!!row.upper_enabled,
   upperThresholdJpy:row.upper_threshold_jpy,
   cycleStartMonth:row.cycle_start_month,cycleStartDay:row.cycle_start_day,version:row.version
  }:{name,enabled:false,lowerEnabled:false,lowerThresholdJpy:100000,
    upperEnabled:false,upperThresholdJpy:300000,cycleStartMonth:10,cycleStartDay:11,version:0})
 }
 if(method!=='POST')return json({error:'method_not_allowed'},405)
 const body=await request.json().catch(()=>null)
 const name=typeof body?.name==='string'?body.name.trim():''
 const settings=body?.settings
 if(!name||name.length>80||!validCreditCardAlertSettings(settings))
  return json({error:'invalid_alert_settings'},400)
 const card=await db.prepare("SELECT name FROM payment_sources WHERE name=?1 AND source_type='standard' AND COALESCE(stat_group,'card')='card' AND is_archived=0").bind(name).first()
 if(!card)return json({error:'credit_card_not_found'},404)
 const identity=await db.prepare("SELECT 1 FROM homeflow_identity_links WHERE user_id=?1 AND household_id=?2 AND state='active'")
  .bind(userId,householdId).first()
 if(!identity)return json({error:'owner_identity_unavailable'},403)
 await db.prepare(`INSERT INTO credit_card_spending_alert_settings
  (payment_source,household_id,owner_user_id,enabled,lower_enabled,lower_threshold_jpy,
   upper_enabled,upper_threshold_jpy,cycle_start_month,cycle_start_day,version,updated_at)
  VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1,?11)
  ON CONFLICT(payment_source) DO UPDATE SET
   enabled=excluded.enabled,lower_enabled=excluded.lower_enabled,
   lower_threshold_jpy=excluded.lower_threshold_jpy,upper_enabled=excluded.upper_enabled,
   upper_threshold_jpy=excluded.upper_threshold_jpy,
   cycle_start_month=excluded.cycle_start_month,cycle_start_day=excluded.cycle_start_day,
   version=credit_card_spending_alert_settings.version+1,updated_at=excluded.updated_at
  WHERE credit_card_spending_alert_settings.household_id=excluded.household_id
   AND credit_card_spending_alert_settings.owner_user_id=excluded.owner_user_id`)
  .bind(name,householdId,userId,settings.enabled?1:0,settings.lowerEnabled?1:0,
   settings.lowerEnabled?settings.lowerThresholdJpy:0,settings.upperEnabled?1:0,
   settings.upperEnabled?settings.upperThresholdJpy:0,settings.cycleStartMonth,
   settings.cycleStartDay,Date.now()).run()
 const saved=await db.prepare("SELECT version FROM credit_card_spending_alert_settings WHERE payment_source=?1 AND household_id=?2 AND owner_user_id=?3")
  .bind(name,householdId,userId).first()
 if(!saved)return json({error:'alert_owner_conflict'},409)
 return json({ok:true,version:saved.version})
}
export async function privateCreditCardSpendingAlertSnapshot(env,{householdId,ownerUserId,day}){
 if(!env?.DB||typeof householdId!=='string'||!householdId||typeof ownerUserId!=='string'||
  !/^[0-9a-f-]{36}$/i.test(ownerUserId)||!dateOK(day))return json({error:'invalid_identity'},400)
 const db=env.DB
 const identity=await db.prepare("SELECT 1 FROM homeflow_identity_links WHERE user_id=?1 AND household_id=?2 AND state='active'")
  .bind(ownerUserId,householdId).first()
 if(!identity)return json({error:'not_authorized'},403)
 const {results=[]}=await db.prepare(`SELECT s.payment_source,s.enabled,s.lower_enabled,
  s.lower_threshold_jpy,s.upper_enabled,s.upper_threshold_jpy,s.cycle_start_month,
  s.cycle_start_day,s.version,p.name
  FROM credit_card_spending_alert_settings s JOIN payment_sources p ON p.name=s.payment_source
  WHERE s.household_id=?1 AND s.owner_user_id=?2 AND s.enabled=1
   AND p.source_type='standard' AND COALESCE(p.stat_group,'card')='card'
   AND p.is_archived=0 ORDER BY s.payment_source LIMIT 101`)
  .bind(householdId,ownerUserId).all()
 if(results.length>100)return json({error:'alert_limit'},409)
 const items=[]
 for(const row of results){
  const period=cardSpendingPeriod(day,row.cycle_start_month,row.cycle_start_day)
  if(!period||!Number.isSafeInteger(row.version)||row.version<1)continue
  const total=await db.prepare(`SELECT COALESCE(SUM(amount),0) AS amount FROM entries
   WHERE payment_source=?1 AND type='expense' AND amount>0
    AND date>=?2 AND date<=?3
    AND NOT (amount=0 AND (COALESCE(client_request_id,'') LIKE 'hfcard:%'
      OR COALESCE(client_request_id,'') LIKE 'hfprepaid:%'))`)
   .bind(row.payment_source,period.start,period.end).first()
  const amount=Number(total?.amount||0)
  if(!Number.isSafeInteger(amount)||amount<0)throw Error('invalid_credit_card_spending_total')
  items.push({name:row.name,version:row.version,amount,periodStart:period.start,
   periodEnd:period.end,lowerEnabled:!!row.lower_enabled,
   lowerThresholdJpy:row.lower_threshold_jpy,upperEnabled:!!row.upper_enabled,
   upperThresholdJpy:row.upper_threshold_jpy})
 }
 return json({ok:true,householdId,ownerUserId,day,items})
}
