// Private notification projections need only current balances. Keep ownership
// checks inside each bounded SELECT, and do not build UI month/history reports
// or query owners once per card. No balance or authorization is cached.
import {prepaidSchemaReady} from './prepaid-assets.js'

const validKeys=keys=>Array.isArray(keys)&&keys.length<=100&&
 keys.every(key=>typeof key==='string'&&key.length>0&&key.length<=160)
const todayJST=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10)

export async function legacyPrepaidAlertBalances(db,{keys,householdId,ownerUserId,day=todayJST()}){
 if(!validKeys(keys)||!householdId||!ownerUserId)throw Error('invalid_alert_scope')
 if(!keys.length)return []
 if(!await prepaidSchemaReady(db))throw Error('prepaid_migration_required')
 const pending=await db.prepare("SELECT name FROM payment_sources WHERE source_type='prepaid' AND opening_date='__restore_pending__' LIMIT 1").first()
 if(pending)throw Error('prepaid_restore_incomplete')
 const {results}=await db.prepare(`SELECT p.name,p.opening_balance,
   COALESCE((SELECT SUM(e.amount) FROM entries e
     WHERE e.type='transfer' AND e.transfer_target='prepaid:'||p.name
       AND e.id>p.opening_entry_id AND (e.date>=p.opening_date OR COALESCE(e.transfer_date,e.date)>=p.opening_date) AND e.date<=?1
       AND COALESCE(e.transfer_date,e.date)<=?1
       AND COALESCE(e.payment_source,'')<>p.name),0) AS charged,
   COALESCE((SELECT SUM(e.amount) FROM entries e
     WHERE e.type='income' AND e.category='ポイント還元' AND e.payment_source=p.name
       AND e.id>p.opening_entry_id AND e.date>=p.opening_date AND e.date<=?1),0) AS earned,
   COALESCE((SELECT SUM(e.amount) FROM entries e
     WHERE e.type='expense' AND e.payment_source=p.name
       AND e.id>p.opening_entry_id AND e.date>=p.opening_date AND e.date<=?1),0) AS spent,
   COALESCE((SELECT SUM(e.amount) FROM entries e
     WHERE e.type='transfer' AND e.payment_source=p.name
       AND e.id>p.opening_entry_id AND (e.date>=p.opening_date OR COALESCE(e.transfer_date,e.date)>=p.opening_date) AND e.date<=?1
       AND COALESCE(e.transfer_date,e.date)<=?1
       AND COALESCE(e.transfer_target,'')<>'prepaid:'||p.name),0) AS transferred_out
   FROM payment_sources p JOIN family_legacy_owner_claims c
     ON c.record_scope='payment_source' AND c.record_key=p.name
   WHERE c.household_id=?2 AND c.owner_user_id=?3
     AND p.source_type='prepaid' AND p.is_archived=0
     AND p.name IN (SELECT value FROM json_each(?4))`)
  // A bounded JSON set keeps 100 enabled cards below D1's 100-parameter limit.
  .bind(day,householdId,ownerUserId,JSON.stringify(keys)).all()
 return (results||[]).map(row=>({name:row.name,
  balance:Number(row.opening_balance)+Number(row.charged)+Number(row.earned)-Number(row.spent)-Number(row.transferred_out)}))
}

export async function memberPrepaidAlertBalances(db,{keys,householdId,ownerUserId}){
 if(!validKeys(keys)||!householdId||!ownerUserId)throw Error('invalid_alert_scope')
 if(!keys.length)return []
 const {results}=await db.prepare(`SELECT a.account_id,a.label AS name,a.opening_balance,
   COALESCE((SELECT SUM(j.delta_jpy) FROM family_prepaid_balance_journal j
     WHERE j.prepaid_account_id=a.account_id AND j.household_id=a.household_id),0) AS journal,
   COALESCE((SELECT SUM(t.amount_jpy) FROM family_member_prepaid_topups t
     WHERE t.prepaid_account_id=a.account_id AND t.household_id=a.household_id),0) AS direct_topups,
   COALESCE((SELECT SUM((CASE WHEN k.after_account_id=a.account_id THEN k.after_amount_jpy ELSE 0 END)
     -(CASE WHEN k.before_account_id=a.account_id THEN k.before_amount_jpy ELSE 0 END))
     FROM family_member_prepaid_topup_corrections k WHERE k.household_id=a.household_id
       AND (k.before_account_id=a.account_id OR k.after_account_id=a.account_id)),0) AS correction_delta,
   COALESCE((SELECT SUM(c.amount_jpy) FROM family_points_prepaid_credits c
     WHERE c.prepaid_account_id=a.account_id AND c.household_id=a.household_id),0) AS points_credit,
   COALESCE((SELECT SUM(r.debited_prepaid_jpy) FROM family_points_prepaid_refunds r
     WHERE r.prepaid_account_id=a.account_id AND r.household_id=a.household_id),0) AS points_refund
   FROM family_financial_accounts a
   WHERE a.household_id=?1 AND a.owner_user_id=?2 AND a.account_kind='prepaid'
     AND a.origin='member_created' AND a.is_archived=0
     AND a.account_id IN (SELECT value FROM json_each(?3))`)
  .bind(householdId,ownerUserId,JSON.stringify(keys)).all()
 const cards=[]
 for(const row of results||[]){
  if(!/^[a-f0-9]{32}$/i.test(row.account_id)||typeof row.name!=='string'||
   ![row.opening_balance,row.journal,row.direct_topups,row.correction_delta,row.points_credit,row.points_refund]
    .every(Number.isSafeInteger))throw Error('invalid_wallet_balance')
  const balance=row.opening_balance+row.journal+row.direct_topups+row.correction_delta+row.points_credit-row.points_refund
  if(!Number.isSafeInteger(balance)||balance<0)throw Error('invalid_wallet_balance')
  cards.push({account_id:row.account_id,name:row.name,balance})
 }
 return cards
}
