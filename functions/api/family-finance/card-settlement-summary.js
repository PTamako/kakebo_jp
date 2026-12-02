// Household-shared, account-ID-scoped CARD liability projection.
// Purchases are the only expenses. Approved bank settlement allocations
// reduce the payable; transfer entries are never counted as spending.
const safe=x=>Number.isSafeInteger(Number(x))&&Number(x)>=0?Number(x):null;
export async function memberCardLiabilities(db,household,settlementEnabled,{accountOwnerUserId=null}={}){
 if(!household||typeof household!=='string')return null;
 if(accountOwnerUserId!==null&&(typeof accountOwnerUserId!=='string'||!accountOwnerUserId))return null;
 // Keep immutable original charges, then apply ONLY owner-approved,
 // signed adjustment effects. No direct mutation of the purchase evidence.
 const hasCorrections=!!await db.prepare("SELECT 1 FROM sqlite_master "+
  "WHERE type='table' AND name='family_approved_account_effects' LIMIT 1").bind().first();
 const hasOwnerCorrections=!!await db.prepare("SELECT 1 FROM sqlite_master "+
  "WHERE type='table' AND name='family_owner_account_effects' LIMIT 1").bind().first();
 const ownerUnion=hasOwnerCorrections?
   " UNION ALL SELECT o.account_id,o.bill_month,o.delta_jpy,o.purchase_count_delta "+
   "FROM family_owner_account_effects o WHERE o.household_id=? AND o.account_kind='credit_card'":'';
 const common=hasCorrections?
  'SELECT x.account_id,x.bill_month,COALESCE(SUM(x.amount_jpy),0) amount_jpy,'+
   'SUM(x.purchases) purchases FROM ('+
   'SELECT p.account_id,p.bill_month,p.amount_jpy,1 purchases '+
   'FROM family_card_purchase_applied p WHERE p.household_id=? UNION ALL '+
   "SELECT e.account_id,e.bill_month,e.delta_jpy,e.purchase_count_delta "+
   "FROM family_approved_account_effects e WHERE e.household_id=? AND e.account_kind='credit_card'"+
   ownerUnion+') x GROUP BY x.account_id,x.bill_month':
  'SELECT p.account_id,p.bill_month,COALESCE(SUM(p.amount_jpy),0) amount_jpy,'+
   'COUNT(*) purchases FROM family_card_purchase_applied p '+
   'WHERE p.household_id=? GROUP BY p.account_id,p.bill_month';
 const statementSql=settlementEnabled?
  'WITH gross AS ('+common+'), paid AS ('+
  'SELECT original.account_id,original.bill_month,SUM(alloc.amount_jpy) settled_jpy '+
  'FROM family_card_settlement_allocations alloc '+
  'JOIN family_card_purchase_applied original ON original.homeflow_request_id=alloc.purchase_request_id '+
  'JOIN family_card_settlements_applied settled ON settled.homeflow_request_id=alloc.homeflow_request_id '+
  'WHERE original.household_id=? AND settled.household_id=? '+
  'AND settled.card_account_id=original.account_id '+
  'GROUP BY original.account_id,original.bill_month), offsets AS ('+
  'SELECT original.account_id,original.bill_month,'+
   'SUM(o.amount_jpy-COALESCE(ref.restored_jpy,0)) points_offset_jpy '+
  'FROM family_points_card_offsets o JOIN family_card_purchase_applied original '+
  'ON original.homeflow_request_id=o.purchase_request_id '+
   'LEFT JOIN family_points_card_offset_refunds ref ON ref.original_request_id=o.homeflow_request_id '+
  'WHERE original.household_id=? GROUP BY original.account_id,original.bill_month) '+
  'SELECT g.account_id,g.bill_month,g.amount_jpy,g.purchases,a.label,a.owner_user_id,'+
  'COALESCE(paid.settled_jpy,0) settled_jpy,COALESCE(offsets.points_offset_jpy,0) points_offset_jpy FROM gross g '+
  'JOIN family_financial_accounts a ON a.account_id=g.account_id '+
  'LEFT JOIN paid ON paid.account_id=g.account_id AND paid.bill_month=g.bill_month '+
  'LEFT JOIN offsets ON offsets.account_id=g.account_id AND offsets.bill_month=g.bill_month '+
  'WHERE a.household_id=? AND (g.amount_jpy>0 AND g.purchases>0 '+
  'OR COALESCE(paid.settled_jpy,0)>0 OR COALESCE(offsets.points_offset_jpy,0)>0)':
  'WITH gross AS ('+common+') '+
  'SELECT g.account_id,g.bill_month,g.amount_jpy,g.purchases,a.label,a.owner_user_id,'+
  '0 settled_jpy,0 points_offset_jpy FROM gross g JOIN family_financial_accounts a ON a.account_id=g.account_id '+
  'WHERE a.household_id=? AND g.amount_jpy>0 AND g.purchases>0';
 // Window aggregates run before LIMIT: the detail list remains bounded, but
 // old unpaid balances and unapplied credit cannot vanish from asset totals
 // merely because newer (including settled) statements fill the first page.
 const invalidAmount='CASE WHEN s.amount_jpy<0 OR s.settled_jpy<0 OR s.points_offset_jpy<0 OR s.purchases<0 '+
   'OR s.amount_jpy>9007199254740991 OR s.settled_jpy>9007199254740991 '+
   'OR s.points_offset_jpy>9007199254740991 OR s.purchases>9007199254740991 '+
   "OR typeof(s.amount_jpy)<>'integer' OR typeof(s.settled_jpy)<>'integer' "+
   "OR typeof(s.points_offset_jpy)<>'integer' OR typeof(s.purchases)<>'integer' "+
   'THEN 1 ELSE 0 END';
 // Personal balances require every month for each authorized account. Do
 // the identity filter and per-account aggregation before limiting accounts,
 // rather than filtering the household's newest 200 statement details.
 const sql=accountOwnerUserId?
  'SELECT s.account_id,s.owner_user_id,'+
   'SUM(MAX(0,s.amount_jpy-s.settled_jpy-s.points_offset_jpy)) liability_jpy,'+
   'SUM(MAX(0,s.settled_jpy+s.points_offset_jpy-s.amount_jpy)) unapplied_card_credit_jpy,'+
   'MAX('+invalidAmount+') invalid_amount FROM ('+statementSql+') s '+
   'WHERE s.owner_user_id=? GROUP BY s.account_id,s.owner_user_id ORDER BY s.account_id LIMIT 101':
  'SELECT s.*,'+
  'SUM(MAX(0,s.amount_jpy-s.settled_jpy-s.points_offset_jpy)) OVER() total_liability_jpy,'+
  'SUM(MAX(0,s.settled_jpy+s.points_offset_jpy-s.amount_jpy)) OVER() total_credit_jpy,'+
  'COUNT(*) OVER() statement_count,'+
  'MAX('+invalidAmount+') OVER() invalid_amount '+
  'FROM ('+statementSql+') s ORDER BY s.bill_month DESC,s.account_id LIMIT 200';
 const commonArgs=hasCorrections?[household,household,...(hasOwnerCorrections?[household]:[])]:[household];
 const args=settlementEnabled?
  [...commonArgs,household,household,household,household]:[...commonArgs,household];
 const rows=(await db.prepare(sql).bind(...args,...(accountOwnerUserId?[accountOwnerUserId]:[])).all()).results||[];
 if(accountOwnerUserId){
  if(rows.length>100)return null;
  const items=[];let total=0,totalCredit=0;
  for(const row of rows){
   const liability=safe(row.liability_jpy),credit=safe(row.unapplied_card_credit_jpy);
   if(liability===null||credit===null||Number(row.invalid_amount)!==0||row.owner_user_id!==accountOwnerUserId)return null;
   total+=liability;totalCredit+=credit;
   if(!Number.isSafeInteger(total)||!Number.isSafeInteger(totalCredit))return null;
   items.push({account_id:row.account_id,owner_user_id:row.owner_user_id,
    liability_jpy:liability,unapplied_card_credit_jpy:credit});
  }
  return {items,total,total_unapplied_card_credit_jpy:totalCredit,net_card_position_jpy:total-totalCredit};
 }
 const total=rows.length?safe(rows[0].total_liability_jpy):0;
 const totalCredit=rows.length?safe(rows[0].total_credit_jpy):0;
 const statementCount=rows.length?safe(rows[0].statement_count):0;
 if(total===null||totalCredit===null||statementCount===null||Number(rows[0]?.invalid_amount||0)!==0)return null;
 const items=[];
 for(const x of rows){
  const gross=safe(x.amount_jpy),settled=safe(x.settled_jpy),pointsOffset=safe(x.points_offset_jpy),count=safe(x.purchases);
  if(gross===null||settled===null||pointsOffset===null||count===null)return null;
  // Real bank payments and redeemed points remain CREDIT on their real
  // source card after a correction moves the purchase elsewhere. No fake
  // bank refund or points issuance. Positive liability and unapplied credit
  // are reported separately, so neither disappears from the balance sheet.
  const net=gross-settled-pointsOffset;
  const outstanding=Math.max(0,net),unappliedCredit=Math.max(0,-net);
  if(!Number.isSafeInteger(net))return null;
  items.push({account_id:x.account_id,account_label:x.label,owner_user_id:x.owner_user_id,
   closing_month:x.bill_month,gross_charges_jpy:gross,settled_jpy:settled,
   points_offset_jpy:pointsOffset,unapplied_card_credit_jpy:unappliedCredit,
   liability_jpy:outstanding,net_position_jpy:net,purchases:count,payment_due_date:null,
   settlement_status:!settlementEnabled?'not_reconciled':
    unappliedCredit>0?'unapplied_credit':
    outstanding===0?'settled':settled+pointsOffset>0?'partially_settled':'unsettled'});
 }
 return {items,total,total_unapplied_card_credit_jpy:totalCredit,
  net_card_position_jpy:total-totalCredit,statement_count:statementCount,
  has_more:statementCount>items.length};
}
