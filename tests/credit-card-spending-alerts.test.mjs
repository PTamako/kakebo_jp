import test from 'node:test'
import {cardRuleRows,cardRuleStatus,sortCardRuleRows} from '../src/card-alert-rule-view.js'
import {canAddCardAlertRule,countLiveCardAlertRules} from '../src/credit-card-alert-settings.js'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {cardSpendingPeriod,validCreditCardAlertSettings,handleCreditCardAlertSettings,
 privateCreditCardSpendingAlertSnapshot,prepareCreditCardAlertWrite} from '../functions/api/credit-card-spending-alerts.js'
import {creditCardAlertDefaults,creditCardAlertDraft,sameCreditCardAlertSettings,
 validPaymentSourceName} from '../src/credit-card-alert-settings.js'
import {onRequest} from '../functions/api/[[path]].js'

const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',member='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const proof={verified:true,userId:owner,householdId:'household'}
const settings=(extra={})=>({...creditCardAlertDefaults(),enabled:true,...extra})
function fixture(t){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close())
 sqlite.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,description TEXT);
  CREATE TABLE homeflow_identity_links(user_id TEXT PRIMARY KEY,household_id TEXT,role TEXT,state TEXT);
  CREATE TABLE family_legacy_owner_claims(record_scope TEXT,record_key TEXT,household_id TEXT,owner_user_id TEXT);
  CREATE TABLE payment_sources(name TEXT PRIMARY KEY,source_type TEXT DEFAULT 'standard',stat_group TEXT DEFAULT 'card',
   is_archived INTEGER DEFAULT 0,closing_day INTEGER);
  CREATE TABLE entries(id INTEGER PRIMARY KEY,payment_source TEXT,date TEXT,type TEXT,amount INTEGER);
  CREATE INDEX idx_entries_type_payment_date ON entries(type,payment_source,date);`)
 sqlite.prepare('INSERT INTO homeflow_identity_links VALUES(?,?,?,?)').run(owner,'household','owner','active')
 sqlite.prepare('INSERT INTO homeflow_identity_links VALUES(?,?,?,?)').run(member,'household','member','active')
 sqlite.exec("INSERT INTO payment_sources(name,closing_day) VALUES('楽天カード',10),('新カード',NULL),('現金',NULL);")
 sqlite.prepare('INSERT INTO family_legacy_owner_claims VALUES(?,?,?,?)').run('payment_source','楽天カード','household',owner)
 sqlite.exec(readFileSync(new URL('../migrations/0113_credit_card_spending_alerts.sql',import.meta.url),'utf8'))
 sqlite.exec(readFileSync(new URL('../migrations/0114_credit_card_alert_periods.sql',import.meta.url),'utf8'))
 const queries=[]
 const db={prepare(sql){
  queries.push(sql);const statement=sqlite.prepare(sql)
  const bound=(args=[])=>({async first(){return statement.get(...args)||null},
   async all(){return {results:statement.all(...args)}},
   async run(){return {meta:{changes:statement.run(...args).changes}}}})
  return {...bound(),bind(...args){return bound(args)}}
 },async batch(statements){
  sqlite.exec('BEGIN IMMEDIATE')
  try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results}
  catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const post=(value=settings(),expectedVersion=0,name='楽天カード',identity=proof)=>handleCreditCardAlertSettings(db,
  new Request('https://kakeibo.test/api/credit-card-spending-alerts',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({name,settings:value,expectedVersion})}),'POST',identity)
 const get=(name='楽天カード',identity=proof)=>handleCreditCardAlertSettings(db,
  new Request('https://kakeibo.test/api/credit-card-spending-alerts?name='+encodeURIComponent(name)),'GET',identity)
 const snapshot=(extra={})=>privateCreditCardSpendingAlertSnapshot({DB:db,KAKEIBO_FAMILY_HOUSEHOLD_ID:'household'},
  {householdId:'household',ownerUserId:owner,day:'2026-12-02',...extra})
 return {sqlite,db,queries,post,get,snapshot}
}

test('annual boundaries, leap days, early years and unsupported extremes are exact',()=>{
 assert.deepEqual(cardSpendingPeriod('2026-10-10',10,11),{start:'2025-10-11',end:'2026-10-10'})
 assert.deepEqual(cardSpendingPeriod('2026-10-11',10,11),{start:'2026-10-11',end:'2027-10-10'})
 assert.deepEqual(cardSpendingPeriod('2025-02-28',2,29),{start:'2025-02-28',end:'2026-02-27'})
 assert.deepEqual(cardSpendingPeriod('2024-02-28',2,29),{start:'2023-02-28',end:'2024-02-28'})
 assert.deepEqual(cardSpendingPeriod('0099-03-01',2,29),{start:'0099-02-28',end:'0100-02-27'})
 assert.deepEqual(cardSpendingPeriod('2026-01-01',1,1),{start:'2026-01-01',end:'2026-12-31'})
 for(const day of ['2025-02-29','2026-02-30','0000-01-01','0001-01-01','9999-12-31'])
  assert.equal(cardSpendingPeriod(day,10,11),null,day)
 assert.equal(cardSpendingPeriod('2026-12-02',4,31),null)
})
test('disabled alerts preserve configured thresholds; invalid numeric input cannot silently disable a side',()=>{
 const disabled=settings({enabled:false})
 assert.equal(validCreditCardAlertSettings(disabled),true)
 assert.equal(sameCreditCardAlertSettings(settings(),{...settings(),version:999}),true)
 for(const extra of [{lowerThresholdJpy:-1},{lowerThresholdJpy:1.2},{upperThresholdJpy:NaN},
  {lowerThresholdJpy:300000},{cycleStartMonth:0},{cycleStartMonth:4,cycleStartDay:31},
  {upperThresholdJpy:100000001},{lowerEnabled:false,lowerThresholdJpy:123}])
  assert.equal(validCreditCardAlertSettings(settings(extra)),false,JSON.stringify(extra))
 const draft=creditCardAlertDraft({enabled:true,lower:'-2',upper:'300',month:10,day:11})
 assert.equal(draft.lowerEnabled,true);assert.equal(validCreditCardAlertSettings(draft),false)
 const upperOnly=creditCardAlertDraft({enabled:true,lower:'',upper:'300',month:10,day:11})
 assert.equal(validCreditCardAlertSettings(upperOnly),true);assert.equal(upperOnly.lowerThresholdJpy,0)
})
test('SQLite: only the actual active owner can read or set even an unclaimed new card',async t=>{
 const {get,post,snapshot,sqlite}=fixture(t)
 const memberProof={...proof,userId:member}
 assert.equal((await get('新カード',memberProof)).status,403)
 assert.equal((await post(settings(),0,'新カード',memberProof)).status,403)
 assert.equal((await snapshot({ownerUserId:member})).status,403)
 assert.equal((await snapshot({householdId:'other'})).status,403)
 assert.equal((await post(settings(),0,'新カード')).status,200)
 assert.equal((await get('現金')).status,400)
 sqlite.prepare('UPDATE homeflow_identity_links SET state=? WHERE user_id=?').run('revoked',owner)
 assert.equal((await get('新カード')).status,403)
 assert.equal((await snapshot()).status,403)
})
test('SQLite: an active owner cannot claim a card attributed to another person',async t=>{
 const {sqlite,post,get}=fixture(t)
 sqlite.prepare('UPDATE family_legacy_owner_claims SET owner_user_id=?').run(member)
 assert.equal((await get()).status,403)
 assert.equal((await post()).status,403)
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM credit_card_spending_alert_settings').get().n,0)
})
test('SQLite: all legacy ASCII control names are isolated, rejected by settings and repairable without changing alert identity',async t=>{
 const f=fixture(t);await f.post()
 const card=f.sqlite.prepare('INSERT INTO payment_sources(name) VALUES(?)')
 const alert=f.sqlite.prepare(`INSERT INTO credit_card_spending_alert_settings
  (payment_source,household_id,owner_user_id,enabled,updated_at) VALUES(?,?,?,1,?)`)
 for(let code=0;code<32;code++){
  const name='旧'+String.fromCharCode(code)+'カード'
  card.run(name);alert.run(name,'household',owner,Date.now())
  assert.equal((await f.get(name)).status,400,'read control '+code)
  assert.equal((await f.post(settings(),1,name)).status,400,'write control '+code)
 }
 f.queries.length=0
 const projected=await f.snapshot();assert.equal(projected.status,200)
 assert.deepEqual((await projected.json()).items.map(item=>item.name),['楽天カード'])
 assert.equal(f.queries.length,3)
 const oldName='旧\tカード',id=f.sqlite.prepare('SELECT alert_id FROM credit_card_spending_alert_settings WHERE payment_source=?').get(oldName).alert_id
 const call=await authorizedCardRoute(f)
 const repaired=await call({oldName,name:'修正したカード',sourceType:'standard',statGroup:'card',
  expected:{sourceType:'standard',statGroup:'card',closingDay:null,isArchived:0}})
 assert.equal(repaired.status,200,JSON.stringify(await repaired.json()))
 const restored=(await (await f.snapshot()).json()).items.find(item=>item.name==='修正したカード')
 assert.equal(restored.alertId,id)
})
test('SQLite: retries keep alert id/version stable, stale changes return 409, disabled amounts survive reload',async t=>{
 const {post,get}=fixture(t)
 const saved=await (await post()).json();assert.equal(saved.version,1);assert.match(saved.settings.alertId,/^[a-f0-9]{32}$/)
 const replay=await (await post()).json();assert.equal(replay.version,1);assert.equal(replay.settings.alertId,saved.settings.alertId)
 const changed=await post(settings({lowerThresholdJpy:120000}),1);assert.equal(changed.status,200)
 assert.equal((await post(settings({lowerThresholdJpy:110000}),1)).status,409)
 assert.equal((await post(settings({lowerThresholdJpy:120000,enabled:false}),2)).status,200)
 const off=await (await get()).json()
 assert.equal(off.enabled,false);assert.equal(off.lowerThresholdJpy,120000);assert.equal(off.upperThresholdJpy,300000)
 assert.equal(off.lowerEnabled,true);assert.equal(off.upperEnabled,true);assert.equal(off.version,3)
 assert.equal((await post(settings({lowerThresholdJpy:120000}),3)).status,200)
})
test('SQLite: projection counts dated expense rows only and makes three queries for any card count',async t=>{
 const {sqlite,post,snapshot,queries}=fixture(t)
 await post();await post(settings({cycleStartMonth:1,cycleStartDay:1}),0,'新カード')
 const insert=sqlite.prepare('INSERT INTO entries(payment_source,date,type,amount) VALUES(?,?,?,?)')
 for(const [date,type,amount] of [['2026-10-10','expense',999],['2026-10-11','expense',100000],
  ['2026-12-02','expense',25000],['2026-12-03','expense',90000],['2026-12-01','transfer',70000],
  ['2026-12-01','income',8000],['2026-12-01','expense',0]])insert.run('楽天カード',date,type,amount)
 insert.run('新カード','2026-01-01','expense',600)
 const ledger=JSON.stringify(sqlite.prepare('SELECT * FROM entries').all());queries.length=0
 const result=await snapshot();assert.equal(result.status,200)
 const body=await result.json(),card=body.items.find(x=>x.name==='楽天カード')
 assert.equal(card.amount,125000);assert.equal(card.periodStart,'2026-10-11');assert.equal(card.periodEnd,'2027-10-10')
 assert.equal(body.items.find(x=>x.name==='新カード').amount,600)
 assert.equal(queries.length,3);assert.ok(queries.every(query=>/^SELECT/.test(query)))
 assert.equal(JSON.stringify(sqlite.prepare('SELECT * FROM entries').all()),ledger)
 const id=card.alertId
 sqlite.exec("UPDATE payment_sources SET name='改名カード' WHERE name='楽天カード'; UPDATE entries SET payment_source='改名カード' WHERE payment_source='楽天カード';")
 const renamed=(await (await snapshot()).json()).items.find(x=>x.name==='改名カード')
 assert.equal(renamed.alertId,id);assert.equal(renamed.amount,125000)
 sqlite.exec("UPDATE payment_sources SET is_archived=1 WHERE name='改名カード'")
 assert.deepEqual((await (await snapshot()).json()).items.map(x=>x.name),['新カード'])
})
test('SQLite: revoked identities, invalid days and inconsistent persisted settings fail closed',async t=>{
 const {sqlite,post,snapshot,queries}=fixture(t)
 await post();queries.length=0
 assert.equal((await snapshot({day:'2026-02-30'})).status,400);assert.equal(queries.length,0)
 sqlite.exec('PRAGMA ignore_check_constraints=ON; UPDATE credit_card_spending_alert_settings SET cycle_start_month=0;')
 assert.equal((await snapshot()).status,503)
})
test('SQLite: 100 configured cards use one aggregate, while 101 fail explicitly without truncation',async t=>{
 const {sqlite,snapshot,queries}=fixture(t)
 const card=sqlite.prepare('INSERT INTO payment_sources(name) VALUES(?)')
 const alert=sqlite.prepare(`INSERT INTO credit_card_spending_alert_settings
  (payment_source,household_id,owner_user_id,enabled,updated_at) VALUES(?,?,?,1,?)`)
 for(let index=0;index<100;index++){
  const name='カード'+index;card.run(name);alert.run(name,'household',owner,Date.now())
 }
 queries.length=0
 const hundred=await snapshot();assert.equal(hundred.status,200)
 assert.equal((await hundred.json()).items.length,100);assert.equal(queries.length,3)
 card.run('101枚目');alert.run('101枚目','household',owner,Date.now())
 const overflow=await snapshot();assert.equal(overflow.status,409);assert.equal((await overflow.json()).error,'alert_limit')
})
test('SQLite: a concurrent settings write after validation aborts the complete metadata transaction',async t=>{
 const {db,sqlite,post}=fixture(t);await post()
 const prepared=await prepareCreditCardAlertWrite(db,{name:'楽天カード',settings:settings({lowerThresholdJpy:110000}),
  expectedVersion:1,ownerProof:proof,cardExpected:{sourceType:'standard',statGroup:'card',closingDay:10,isArchived:0}})
 assert.ok(prepared.statement)
 await post(settings({lowerThresholdJpy:120000}),1)
 await assert.rejects(db.batch([db.prepare("UPDATE payment_sources SET closing_day=12 WHERE name='新カード'"),
  prepared.statement,db.prepare("UPDATE payment_sources SET closing_day=15 WHERE name='楽天カード'")]),/CHECK/)
 assert.equal(sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='新カード'").get().closing_day,null)
 assert.equal(sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='楽天カード'").get().closing_day,10)
 assert.equal(sqlite.prepare('SELECT lower_threshold_jpy FROM credit_card_spending_alert_settings').get().lower_threshold_jpy,120000)
})
test('SQLite: changed metadata after validation aborts without saving an alert first',async t=>{
 const {db,sqlite}=fixture(t)
 const prepared=await prepareCreditCardAlertWrite(db,{name:'楽天カード',settings:settings(),expectedVersion:0,ownerProof:proof,
  cardExpected:{sourceType:'standard',statGroup:'card',closingDay:10,isArchived:0}})
 sqlite.exec("UPDATE payment_sources SET closing_day=12 WHERE name='楽天カード'")
 await assert.rejects(db.batch([prepared.statement,db.prepare("UPDATE payment_sources SET closing_day=15 WHERE name='楽天カード'")]),/CHECK/)
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM credit_card_spending_alert_settings').get().n,0)
 assert.equal(sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='楽天カード'").get().closing_day,12)
})
test('SQLite: stable identifiers and owners cannot be reassigned, even with a direct database write',async t=>{
 const {sqlite,post}=fixture(t);await post()
 assert.throws(()=>sqlite.prepare('UPDATE credit_card_spending_alert_settings SET owner_user_id=?').run(member),/IMMUTABLE/)
 assert.throws(()=>sqlite.exec("UPDATE credit_card_spending_alert_settings SET alert_id='11111111111111111111111111111111'"),/IMMUTABLE/)
 sqlite.prepare("UPDATE homeflow_identity_links SET role='member' WHERE user_id=?").run(owner)
 assert.throws(()=>sqlite.exec('UPDATE credit_card_spending_alert_settings SET enabled=0'),/OWNER_REQUIRED/)
})

async function authorizedCardRoute(f){
 f.sqlite.exec(`ALTER TABLE homeflow_identity_links ADD COLUMN display_name TEXT DEFAULT 'テスト';
  ALTER TABLE payment_sources ADD COLUMN opening_balance INTEGER DEFAULT 0;
  ALTER TABLE payment_sources ADD COLUMN opening_date TEXT DEFAULT '';
  ALTER TABLE payment_sources ADD COLUMN opening_entry_id INTEGER DEFAULT 0;
  ALTER TABLE payment_sources ADD COLUMN sort_order INTEGER DEFAULT 0;
  ALTER TABLE entries ADD COLUMN merchant TEXT;
  ALTER TABLE entries ADD COLUMN transfer_target TEXT;
  ALTER TABLE entries ADD COLUMN client_request_id TEXT;
  CREATE TABLE merchant_rules(payment_source TEXT);
  CREATE TABLE recurring_plans(payment_source TEXT);
  CREATE TABLE card_bills(payment_source TEXT);
  CREATE TABLE homeflow_sso_sessions(token_hash TEXT,user_id TEXT,proof_cipher TEXT,proof_iv TEXT,
   proof_scope TEXT,revoked_at INTEGER,expires_at INTEGER);`)
 const encoder=new TextEncoder(),rawSession='f'.repeat(64),assertion='a'.repeat(64),scope='isolated-card-test'
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32),'AES-GCM',false,['encrypt'])
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(scope)},key,encoder.encode(assertion))
 const hash=Buffer.from(await crypto.subtle.digest('SHA-256',encoder.encode(rawSession))).toString('hex')
 f.sqlite.prepare('INSERT INTO homeflow_sso_sessions VALUES(?,?,?,?,?,NULL,?)').run(hash,owner,
  Buffer.from(cipher).toString('base64'),Buffer.from(iv).toString('base64'),scope,Date.now()+3600000)
 const env={DB:f.db,AUTH_TOKEN:'isolated-test-only',APP_ENV:'production',KAKEIBO_FAMILY_FINANCE_ENABLED:'true',
  KAKEIBO_FAMILY_HOUSEHOLD_ID:'household',KAKEIBO_HOMEFLOW_SSO_ENABLED:'true',
  KAKEIBO_PUBLIC_ORIGIN:'https://kakeibo.test',HOMEFLOW_OAUTH_ORIGIN:'https://homeflow.test',
  KAKEIBO_SSO_ENCRYPTION_KEY:'0'.repeat(64),HOMEFLOW_IDENTITY_SERVICE:{async fetch(){
   return Response.json({active:true,audience:'kakeibo',sub:owner,user_id:owner,
    household_id:'household',role:'owner',nickname:'テスト'})
  }}}
 return (body,action='update')=>onRequest({env,params:{path:['payment-sources',...(action?[action]:[])]},
  request:new Request('https://kakeibo.test/api/payment-sources'+(action?'/'+action:''),{method:'POST',
   headers:{'content-type':'application/json',cookie:'__Host-kakeibo_hf='+rawSession},body:JSON.stringify(body)})})
}
const combinedDraft=()=>({oldName:'楽天カード',name:'楽天カード修正',sourceType:'standard',statGroup:'card',closingDay:15,
 expected:{sourceType:'standard',statGroup:'card',closingDay:10,isArchived:0},
 alertSettings:settings({lowerThresholdJpy:110000}),alertExpectedVersion:0})
test('actual owner-authenticated API: create, restore and both rename routes reject control names before any write',async t=>{
 const f=fixture(t),call=await authorizedCardRoute(f);await f.post()
 const before=JSON.stringify(f.sqlite.prepare('SELECT * FROM credit_card_spending_alert_settings').all())
 for(const name of ['新\0カード','新\tカード','新\nカード','新\x1fカード']){
  for(const [action,body] of [['',{name}],['restore-missing',{name}],
   ['update',{...combinedDraft(),name,alertExpectedVersion:1}],['rename',{oldName:'楽天カード',newName:name}]]){
   const response=await call(body,action)
   assert.equal(response.status,400,action+' '+JSON.stringify(name))
  }
 }
 assert.equal(JSON.stringify(f.sqlite.prepare('SELECT * FROM credit_card_spending_alert_settings').all()),before)
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM payment_sources').get().n,3)
 assert.equal(f.sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='楽天カード'").get().closing_day,10)
})
test('actual owner-authenticated API: combined rename and alerts commit together and preserve alert id',async t=>{
 const f=fixture(t),call=await authorizedCardRoute(f)
 await f.post()
 const id=(await (await f.get()).json()).alertId
 const response=await call({...combinedDraft(),alertExpectedVersion:1})
 const body=await response.json();assert.equal(response.status,200,JSON.stringify(body))
 assert.equal(body.alertSettings.name,'楽天カード修正');assert.equal(body.alertSettings.alertId,id)
 assert.equal(body.alertSettings.lowerThresholdJpy,110000)
 assert.equal(f.sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='楽天カード修正'").get().closing_day,15)
 assert.equal(f.sqlite.prepare("SELECT name FROM payment_sources WHERE name='楽天カード'").get(),undefined)
})
test('actual owner-authenticated API: pre-transaction metadata race returns 409 with no partial alert save',async t=>{
 const f=fixture(t),call=await authorizedCardRoute(f),batch=f.db.batch.bind(f.db)
 f.db.batch=async statements=>{
  f.sqlite.exec("UPDATE payment_sources SET closing_day=12 WHERE name='楽天カード'")
  return batch(statements)
 }
 const response=await call(combinedDraft());assert.equal(response.status,409)
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM credit_card_spending_alert_settings').get().n,0)
 assert.equal(f.sqlite.prepare("SELECT closing_day FROM payment_sources WHERE name='楽天カード'").get().closing_day,12)
 assert.equal(f.sqlite.prepare("SELECT name FROM payment_sources WHERE name='楽天カード修正'").get(),undefined)
})

const sheet=readFileSync(new URL('../src/MobileCardEditorSheet.vue',import.meta.url),'utf8')
const setup=sheet.split('<script setup>')[1].split('</script>')[0]
function editor(initial={}){
 const body=setup.slice(setup.indexOf("const emit=defineEmits"),setup.indexOf('function syncViewport'))
 const save=setup.slice(setup.indexOf('async function save(){'),setup.indexOf('async function danger('))
 const props={mode:'edit',cardName:'楽天カード',card:{source_type:'standard',stat_group:'card'},closingDay:'10',
  paymentSources:['楽天カード'],shareOptions:[],alertSettings:{name:'楽天カード',...creditCardAlertDefaults()},
  alertError:'',alertLoading:false,busy:false,...initial}
 const records=[]
 props.onSave=async value=>{records.push(value)}
 const api=new Function('props','computed','ref','defineEmits','creditCardAlertDefaults','creditCardAlertDraft',
  'validCreditCardAlertSettings','sameCreditCardAlertSettings','validCreditCardAlertAnchor','validPaymentSourceName','cardRuleRows','canAddCardAlertRule','sortCardRuleRows',
  body+'\n'+save+`\nresetDraft();return {save,alertEnabled,lowerThreshold,upperThreshold,dirty,alertValid,name,
   alertDraft,alertDirty,sourceType,statGroup,periodType,startDate,endDate,extraRules,addAlertRule};`)(props,f=>typeof f==='function'?({get value(){return f()}}):({get value(){return f.get()},set value(value){f.set(value)}}),value=>({value}),()=>()=>{},
  creditCardAlertDefaults,creditCardAlertDraft,validCreditCardAlertSettings,sameCreditCardAlertSettings,
  (month,day)=>!!cardSpendingPeriod('2026-12-02',month,day),validPaymentSourceName,cardRuleRows,canAddCardAlertRule,sortCardRuleRows)
 return {api,records,props}
}
test('actual editor setup: unchanged disabled preferences are clean, off/on round-trips, blank sides remain blank',async()=>{
 const {api,records}=editor();assert.equal(api.dirty.value,false)
 api.alertEnabled.value=true;await api.save();assert.equal(records.length,1);assert.equal(records[0].alertExpectedVersion,0)
 assert.equal(records[0].alertSettings.lowerThresholdJpy,100000)
 api.alertEnabled.value=false;assert.equal(api.dirty.value,false)
 const upperOnly=editor({alertSettings:{name:'楽天カード',...settings({lowerEnabled:false,lowerThresholdJpy:0})}})
 assert.equal(upperOnly.api.lowerThreshold.value,'');assert.equal(upperOnly.api.dirty.value,false)
 upperOnly.api.alertEnabled.value=false;await upperOnly.api.save()
 assert.equal(upperOnly.records[0].alertSettings.upperThresholdJpy,300000)
})
test('actual editor setup: failed alert reads permit metadata changes without posting hidden preferences',async()=>{
 const {api,records}=editor({alertSettings:null,alertError:'読み込みエラー'})
 api.name.value='変更したカード';await api.save()
 assert.equal(records.length,1);assert.equal(records[0].alertSettingsChanged,false)
})
test('actual editor setup: control characters cannot be saved in card names',async()=>{
 const {api,records}=editor()
 api.name.value='新\tカード';await api.save();assert.equal(records.length,0)
 api.name.value='新カード';await api.save();assert.equal(records.length,1)
})
test('actual editor setup: invalid numbers and duplicate submit never invoke a second save',async()=>{
 const {api,records,props}=editor();api.alertEnabled.value=true;api.lowerThreshold.value='-10'
 await api.save();assert.equal(records.length,0)
 api.lowerThreshold.value='100000'
 let release;props.onSave=value=>{records.push(value);return new Promise(resolve=>release=resolve)}
 const pending=api.save();await api.save();assert.equal(records.length,1);release();await pending
})

test('custom and billing rules use independent inclusive totals and retain stable identities',async t=>{
 const f=fixture(t)
 const custom=creditCardAlertDraft({enabled:true,lower:'',upper:'44500',month:1,day:1,
  periodType:'custom',startDate:'2026-11-16',endDate:'2026-12-15',ruleName:'キャンペーン'})
 const next=creditCardAlertDraft({enabled:true,lower:'100000',upper:'',month:1,day:16,
  periodType:'monthly',ruleName:'月間'})
 const multiple={...custom,extraRules:[{...next,ruleId:'a'.repeat(32)}]}
 assert.equal((await f.post(multiple)).status,200)
 const saved=await (await f.get()).json()
 assert.equal(saved.periodType,'custom');assert.equal(saved.extraRules.length,1)
 const insert=f.sqlite.prepare('INSERT INTO entries(payment_source,date,type,amount) VALUES(?,?,?,?)')
 for(const [date,amount] of [['2026-11-15',9999],['2026-11-16',25000],['2026-12-15',20000],['2026-12-16',9000]])
  insert.run('楽天カード',date,'expense',amount)
 const first=await (await f.snapshot({day:'2026-12-15'})).json()
 assert.equal(first.items.length,2)
 assert.ok(first.items.every(x=>x.amount===45000))
 const nextDay=await (await f.snapshot({day:'2026-12-16'})).json()
 assert.equal(nextDay.items.length,3)
 assert.equal(nextDay.items.find(x=>x.periodType==='custom').amount,45000)
 assert.equal(nextDay.items.find(x=>x.periodType==='monthly'&&x.periodStart==='2026-12-16').amount,9000)
 assert.equal(first.items.find(x=>x.periodType==='custom').alertId,nextDay.items.find(x=>x.periodType==='custom').alertId)
 assert.equal((await (await f.snapshot({day:'2026-12-23'})).json()).items.some(x=>x.periodType==='custom'),false)
 assert.equal((await f.post({...multiple,extraRules:[multiple.extraRules[0],multiple.extraRules[0]]},1)).status,400)
})

test('editor saves custom dates and independent extra rules without modifying existing card metadata',async()=>{
 const {api,records}=editor()
 api.alertEnabled.value=true
 api.periodType.value='custom';api.startDate.value='2026-11-16';api.endDate.value='2026-12-15'
 api.lowerThreshold.value='';api.upperThreshold.value='44500'
 api.addAlertRule()
 const rule=api.extraRules.value[0];rule.periodType='billing';rule.lower='100000'
 assert.equal(api.alertValid.value,true)
 await api.save()
 assert.equal(records.length,1)
 assert.equal(records[0].detailsChanged,false)
 assert.equal(records[0].alertSettings.periodType,'custom')
 assert.equal(records[0].alertSettings.extraRules[0].periodType,'billing')
})

test('rule view matches each server period total and archives only after its inclusive final day',()=>{
 const first=creditCardAlertDraft({enabled:true,lower:'10000',upper:'44000',month:1,day:1,
  periodType:'custom',startDate:'2026-11-16',endDate:'2026-12-15',ruleName:'first'})
 const second={...first,ruleId:'a'.repeat(32),ruleName:'second',startDate:'2026-12-16',endDate:'2027-01-15'}
 const settings={...first,extraRules:[second],periodTotals:[{ruleId:null,start:first.startDate,end:first.endDate,amount:18000}]}
 let rows=cardRuleRows(settings,15,'2026-12-15')
 assert.deepEqual(rows.map(row=>[row.status,row.amount]),[['active',18000],['upcoming',null]])
 rows=cardRuleRows(settings,15,'2026-12-16')
 assert.deepEqual(rows.map(row=>[row.status,row.amount]),[['ended',18000],['active',null]])
 assert.equal(cardRuleStatus({...first,enabled:false},'2026-12-16'),'ended')
 assert.equal(cardRuleStatus({...first,enabled:false},'2026-12-15'),'paused')
})

test('expired rules no longer consume live quota; bounded archived rules and stable IDs persist',async t=>{
 const f=fixture(t)
 const old=creditCardAlertDraft({enabled:true,lower:'',upper:'44000',month:1,day:1,
  periodType:'custom',startDate:'2020-01-01',endDate:'2020-01-31',ruleName:'終了済み'})
 const active=creditCardAlertDraft({enabled:true,lower:'10000',upper:'44000',month:1,day:16,periodType:'monthly'})
 const rule=(value,n)=>({...value,ruleId:n.toString(16).padStart(32,'0')})
 const archived=Array.from({length:15},(_,i)=>rule(old,i+1))
 const live=Array.from({length:9},(_,i)=>rule(active,i+101))
 const settings={...active,extraRules:[...archived,...live]}
 assert.equal(countLiveCardAlertRules(settings),10)
 assert.equal(canAddCardAlertRule(settings),false)
 assert.equal(validCreditCardAlertSettings(settings),true)
 assert.equal(validCreditCardAlertSettings({...settings,extraRules:[...settings.extraRules,rule(active,200)]}),false)
 assert.equal((await f.post(settings)).status,200)
 const saved=await (await f.get()).json()
 assert.equal(saved.extraRules.length,24)
 assert.equal(saved.extraRules[0].ruleId,archived[0].ruleId)
 const snapshot=await (await f.snapshot({day:'2026-12-03'})).json()
 assert.equal(snapshot.ok,true)
 assert.equal(snapshot.items.length,10)
 assert.ok(snapshot.items.every(item=>item.periodType==='monthly'))
 const editorState=editor({alertSettings:{...saved,periodTotals:[]}})
 editorState.api.extraRules.value.pop()
 assert.equal(canAddCardAlertRule(editorState.api.alertDraft.value),true)
 editorState.api.addAlertRule()
 assert.equal(editorState.api.extraRules.value.length,24)
})

test('card editor contains only rule configuration; per-period amounts remain in card usage',()=>{
 assert.doesNotMatch(sheet,/totalsFor\(|periodTotals|card-rule-list-amount|card-alert-total|利用額の集計/)
 assert.match(sheet,/終了済み/)
 assert.match(sheet,/下限 \{\{cardRuleYen\(row\.lower\)\}\}/)
 const panel=readFileSync(new URL('../src/CardAlertUsagePanel.vue',import.meta.url),'utf8')
 assert.match(panel,/通知ルール別利用額/)
 assert.match(panel,/cardRuleYen\(row\.amount\)/)
 assert.match(panel,/card-rule-meter/)
 assert.match(panel,/card-rule-usage-archive/)
})

test('deleting the primary rule stops only its notifications and preserves extra rules',async t=>{
 const f=fixture(t)
 const primary=creditCardAlertDraft({enabled:true,lower:'10000',upper:'',month:10,day:11,ruleName:'primary'})
 const extra={...creditCardAlertDraft({enabled:true,lower:'',upper:'20000',month:10,day:11,ruleName:'extra'}),ruleId:'a'.repeat(32)}
 assert.equal((await f.post({...primary,extraRules:[extra]})).status,200)
 const before=await (await f.snapshot()).json()
 assert.ok(before.items.some(item=>item.ruleName==='primary'))
 assert.ok(before.items.some(item=>item.ruleName==='extra'))
 const deleted={...primary,primaryDeleted:true,extraRules:[extra]}
 assert.equal(validCreditCardAlertSettings(deleted),true)
 assert.equal((await f.post(deleted,1)).status,200)
 const after=await (await f.snapshot()).json()
 assert.equal(after.items.some(item=>item.ruleName==='primary'),false)
 assert.ok(after.items.some(item=>item.ruleName==='extra'))
 assert.equal(cardRuleRows(deleted,10).some(row=>row.key==='primary'),false)
 assert.equal(countLiveCardAlertRules(deleted),1)
 assert.equal(canAddCardAlertRule(deleted),true)
 const allDeleted={...deleted,extraRules:[]}
 assert.equal((await f.post(allDeleted,2)).status,200)
 assert.deepEqual((await (await f.snapshot()).json()).items,[])
})

test('primary and additional alert rules share one editor and one confirmed delete action',()=>{
 const source=readFileSync(new URL('../src/MobileCardEditorSheet.vue',import.meta.url),'utf8')
 assert.match(source,/const editingRule=computed\(\(\)=>editingRuleKey\.value==='primary'\?primaryRule\.value:/)
 assert.match(source,/v-if="editingRuleKey&&editingRule"/)
 assert.equal((source.match(/@click="deleteEditingRule"/g)||[]).length,1)
 assert.match(source,/if\(editingRuleKey\.value==='primary'\)primaryRule\.value\.deleted=true/)
 assert.match(source,/else extraRules\.value=extraRules\.value\.filter\(rule=>rule\.ruleId!==editingRuleKey\.value\)/)
 assert.doesNotMatch(source,/<article v-for="rule in editingExtra"/)
})
