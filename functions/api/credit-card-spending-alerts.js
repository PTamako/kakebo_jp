// Owner-only settings and read-only, owner-bound HomeFlow spending projection.
import {cardSpendingPeriod,creditCardAlertDefaults,validCreditCardAlertDay,
 validCreditCardAlertSettings,sameCreditCardAlertSettings,validPaymentSourceName} from '../../src/credit-card-alert-settings.js'
export {cardSpendingPeriod,validCreditCardAlertSettings}
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}})
const validName=name=>validPaymentSourceName(name)&&
 !['現金','その他','其他','ポイント還元'].includes(name)
const invalidName='カード名を確認してください（80文字以内、改行・タブなどの制御文字は使用できません）。'
const validIdentity=(householdId,userId)=>typeof householdId==='string'&&householdId.length>0&&householdId.length<=128&&
 typeof userId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
const currentOwner=(db,householdId,userId)=>db.prepare(`SELECT 1 FROM homeflow_identity_links
 WHERE user_id=?1 AND household_id=?2 AND role='owner' AND state='active'`)
 .bind(userId,householdId).first()
const cardOwned=`p.source_type='standard' AND COALESCE(p.stat_group,'card')='card' AND p.is_archived=0
 AND p.name NOT IN ('現金','その他','其他','ポイント還元')
 AND instr(p.name,char(0))=0 AND p.name NOT GLOB ('*['||char(1)||'-'||char(31)||']*')
 AND NOT EXISTS(SELECT 1 FROM family_legacy_owner_claims c
  WHERE c.record_scope='payment_source' AND c.record_key=p.name
   AND (c.household_id<>?2 OR c.owner_user_id<>?3))`
const fromRow=row=>({name:row.payment_source,alertId:row.alert_id,enabled:!!row.enabled,
 lowerEnabled:!!row.lower_enabled,lowerThresholdJpy:row.lower_threshold_jpy,
 upperEnabled:!!row.upper_enabled,upperThresholdJpy:row.upper_threshold_jpy,
 cycleStartMonth:row.cycle_start_month,cycleStartDay:row.cycle_start_day,version:row.version})
export async function readCreditCardAlertSettings(db,name,ownerProof){
 const row=await db.prepare(`SELECT * FROM credit_card_spending_alert_settings
  WHERE payment_source=?1 AND household_id=?2 AND owner_user_id=?3`)
  .bind(name,ownerProof.householdId,ownerProof.userId).first()
 return row?fromRow(row):{name,alertId:null,...creditCardAlertDefaults()}
}
export const creditCardAlertWriteConflict=error=>/credit_card_spending_alert_settings\.version|CHECK constraint failed: version|CREDIT_CARD_ALERT_/i.test(String(error?.message||error))

// Prepend this statement to the card metadata transaction. A stale metadata
// snapshot cannot save only alerts; a stale settings version fails its CHECK
// and rolls back the entire D1 batch.
export async function prepareCreditCardAlertWrite(db,{name,settings,expectedVersion,ownerProof,cardExpected=null}){
 const fail=(error,status)=>({error:json({error},status)})
 if(!ownerProof?.verified||!validIdentity(ownerProof.householdId,ownerProof.userId))return fail('HOMEFLOW_OWNER_REQUIRED',403)
 if(!validName(name))return fail(invalidName,400)
 if(!validCreditCardAlertSettings(settings)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0)
  return fail('invalid_alert_settings',400)
 const {householdId,userId}=ownerProof
 if(!await currentOwner(db,householdId,userId))return fail('owner_identity_unavailable',403)
 const card=await db.prepare(`SELECT p.name FROM payment_sources p WHERE p.name=?1 AND ${cardOwned}`)
  .bind(name,householdId,userId).first()
 if(!card)return fail('credit_card_not_owned',403)
 const existing=await db.prepare('SELECT * FROM credit_card_spending_alert_settings WHERE payment_source=?1').bind(name).first()
 if(existing&&(existing.household_id!==householdId||existing.owner_user_id!==userId))return fail('alert_owner_conflict',409)
 if((existing?.version||0)!==expectedVersion&&(!existing||!sameCreditCardAlertSettings(fromRow(existing),settings)))
  return fail('alert_version_conflict',409)
 const args=[name,householdId,userId,settings.enabled?1:0,settings.lowerEnabled?1:0,settings.lowerThresholdJpy,
  settings.upperEnabled?1:0,settings.upperThresholdJpy,settings.cycleStartMonth,settings.cycleStartDay,expectedVersion,Date.now()]
 let cardGuard=''
 if(cardExpected){
  cardGuard=` AND p.source_type=?13 AND COALESCE(p.stat_group,'card')=?14
   AND p.closing_day IS ?15 AND COALESCE(p.is_archived,0)=?16
   AND (?17=?1 OR NOT EXISTS(SELECT 1 FROM payment_sources WHERE name=?17))`
  args.push(cardExpected.sourceType,cardExpected.statGroup,cardExpected.closingDay,cardExpected.isArchived,cardExpected.newName||name)
 }
 const statement=db.prepare(`INSERT INTO credit_card_spending_alert_settings
  (payment_source,household_id,owner_user_id,enabled,lower_enabled,lower_threshold_jpy,
   upper_enabled,upper_threshold_jpy,cycle_start_month,cycle_start_day,version,updated_at)
  VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,
   CASE WHEN (?11=0 OR EXISTS(SELECT 1 FROM credit_card_spending_alert_settings WHERE payment_source=?1))
    AND EXISTS(SELECT 1 FROM payment_sources p WHERE p.name=?1 AND ${cardOwned}${cardGuard})
    THEN 1 ELSE 0 END,?12)
  ON CONFLICT(payment_source) DO UPDATE SET
   enabled=excluded.enabled,lower_enabled=excluded.lower_enabled,lower_threshold_jpy=excluded.lower_threshold_jpy,
   upper_enabled=excluded.upper_enabled,upper_threshold_jpy=excluded.upper_threshold_jpy,
   cycle_start_month=excluded.cycle_start_month,cycle_start_day=excluded.cycle_start_day,
   version=CASE WHEN credit_card_spending_alert_settings.version=?11
    AND credit_card_spending_alert_settings.household_id=excluded.household_id
    AND credit_card_spending_alert_settings.owner_user_id=excluded.owner_user_id
    THEN credit_card_spending_alert_settings.version+1 ELSE 0 END,updated_at=excluded.updated_at
  WHERE credit_card_spending_alert_settings.household_id<>excluded.household_id
   OR credit_card_spending_alert_settings.owner_user_id<>excluded.owner_user_id
   OR credit_card_spending_alert_settings.enabled<>excluded.enabled
   OR credit_card_spending_alert_settings.lower_enabled<>excluded.lower_enabled
   OR credit_card_spending_alert_settings.lower_threshold_jpy<>excluded.lower_threshold_jpy
   OR credit_card_spending_alert_settings.upper_enabled<>excluded.upper_enabled
   OR credit_card_spending_alert_settings.upper_threshold_jpy<>excluded.upper_threshold_jpy
   OR credit_card_spending_alert_settings.cycle_start_month<>excluded.cycle_start_month
   OR credit_card_spending_alert_settings.cycle_start_day<>excluded.cycle_start_day`).bind(...args)
 return {statement}
}
export async function handleCreditCardAlertSettings(db,request,method,ownerProof){
 if(!ownerProof?.verified||!validIdentity(ownerProof.householdId,ownerProof.userId))return json({error:'HOMEFLOW_OWNER_REQUIRED'},403)
 if(method==='GET'){
  const name=(new URL(request.url).searchParams.get('name')||'').trim()
  if(!validName(name))return json({error:invalidName,code:'invalid_card_name'},400)
  if(!await currentOwner(db,ownerProof.householdId,ownerProof.userId))return json({error:'owner_identity_unavailable'},403)
  const card=await db.prepare(`SELECT p.name FROM payment_sources p WHERE p.name=?1 AND ${cardOwned}`)
   .bind(name,ownerProof.householdId,ownerProof.userId).first()
  if(!card)return json({error:'credit_card_not_owned'},403)
  return json(await readCreditCardAlertSettings(db,name,ownerProof))
 }
 if(method!=='POST')return json({error:'method_not_allowed'},405)
 const body=await request.json().catch(()=>null)
 const name=typeof body?.name==='string'?body.name.trim():''
 const prepared=await prepareCreditCardAlertWrite(db,{name,settings:body?.settings,expectedVersion:body?.expectedVersion,ownerProof})
 if(prepared.error)return prepared.error
 try{await prepared.statement.run()}
 catch(error){if(creditCardAlertWriteConflict(error))return json({error:'alert_version_conflict'},409);throw error}
 const saved=await readCreditCardAlertSettings(db,name,ownerProof)
 if(!saved.version||!sameCreditCardAlertSettings(saved,body.settings))return json({error:'alert_version_conflict'},409)
 return json({ok:true,version:saved.version,settings:saved})
}
export async function privateCreditCardSpendingAlertSnapshot(env,{householdId,ownerUserId,day}){
 if(!env?.DB||!validIdentity(householdId,ownerUserId)||!validCreditCardAlertDay(day))return json({error:'invalid_identity'},400)
 if(env.KAKEIBO_FAMILY_HOUSEHOLD_ID&&env.KAKEIBO_FAMILY_HOUSEHOLD_ID!==householdId)return json({error:'not_authorized'},403)
 const db=env.DB
 if(!await currentOwner(db,householdId,ownerUserId))return json({error:'not_authorized'},403)
 const {results=[]}=await db.prepare(`SELECT s.* FROM credit_card_spending_alert_settings s
  JOIN payment_sources p ON p.name=s.payment_source
  WHERE s.household_id=?2 AND s.owner_user_id=?3 AND s.enabled=1 AND ${cardOwned}
   ORDER BY s.payment_source LIMIT 101`).bind(null,householdId,ownerUserId).all()
 if(results.length>100)return json({error:'alert_limit'},409)
 // Historical invalid names are isolated: one malformed card must not make
 // HomeFlow reject every valid card. The SQL excludes controls before LIMIT;
 // keep the shared validation here too for imported overlong/blank names.
 const cards=results.filter(row=>validName(row.payment_source))
  .map(row=>({row,settings:fromRow(row),period:cardSpendingPeriod(day,row.cycle_start_month,row.cycle_start_day)}))
 if(cards.some(({row,settings,period})=>!period||!validCreditCardAlertSettings(settings)||
   !Number.isSafeInteger(row.version)||row.version<1||!/^[a-f0-9]{32}$/.test(row.alert_id)))return json({error:'invalid_alert_settings'},503)
 if(!cards.length)return json({ok:true,householdId,ownerUserId,day,items:[]})
 // json_each keeps this at one aggregate statement (four bind parameters),
 // even for 100 different annual boundaries. Recheck identity and version so
 // a concurrent disable cannot return a stale enabled setting.
 const periods=cards.map(({row,period})=>({alertId:row.alert_id,version:row.version,start:period.start}))
 const totals=(await db.prepare(`SELECT s.alert_id,COALESCE(SUM(e.amount),0) AS amount
  FROM json_each(?1) periods JOIN credit_card_spending_alert_settings s
   ON s.alert_id=json_extract(periods.value,'$.alertId') AND s.version=json_extract(periods.value,'$.version')
  JOIN payment_sources p ON p.name=s.payment_source
  JOIN homeflow_identity_links l ON l.user_id=s.owner_user_id AND l.household_id=s.household_id
   AND l.role='owner' AND l.state='active'
  LEFT JOIN entries e ON e.payment_source=p.name AND e.type='expense' AND e.amount>0
   AND e.date>=json_extract(periods.value,'$.start') AND e.date<=?4
  WHERE s.household_id=?2 AND s.owner_user_id=?3 AND s.enabled=1 AND ${cardOwned}
  GROUP BY s.alert_id`).bind(JSON.stringify(periods),householdId,ownerUserId,day).all()).results||[]
 const amounts=new Map(totals.map(row=>[row.alert_id,Number(row.amount)]))
 const items=[]
 for(const {row,period} of cards){
  if(!amounts.has(row.alert_id))continue
  const amount=amounts.get(row.alert_id)
  if(!Number.isSafeInteger(amount)||amount<0)throw Error('invalid_credit_card_spending_total')
  items.push({alertId:row.alert_id,name:row.payment_source,version:row.version,amount,
   periodStart:period.start,periodEnd:period.end,lowerEnabled:!!row.lower_enabled,
   lowerThresholdJpy:row.lower_threshold_jpy,upperEnabled:!!row.upper_enabled,upperThresholdJpy:row.upper_threshold_jpy})
 }
 return json({ok:true,householdId,ownerUserId,day,items})
}
