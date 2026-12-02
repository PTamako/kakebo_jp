// Execute the real read projections against disposable SQLite. No live account
// or user data is used; writes are only fixture setup outside the D1 adapter.
import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {legacyPrepaidAlertBalances,memberPrepaidAlertBalances} from '../functions/api/prepaid-alert-balances.js'
import {privatePrepaidAlertSnapshot} from '../functions/api/prepaid-alert-settings.js'
import {handlePrepaid} from '../functions/api/prepaid-assets.js'
import {familyPrepaidReport} from '../functions/api/family-finance/prepaid-report.js'

const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',spouse='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const householdId='home',day='2026-11-22'
const accountId=n=>n.toString(16).padStart(32,'0')
function fixture(t){
 t.mock.timers.enable({apis:['Date'],now:new Date(day+'T03:00:00Z')})
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
 sql.exec(`
 CREATE TABLE homeflow_identity_links(user_id TEXT,household_id TEXT,state TEXT);
 CREATE TABLE family_legacy_owner_claims(record_scope TEXT,record_key TEXT,household_id TEXT,owner_user_id TEXT,PRIMARY KEY(record_scope,record_key));
 CREATE TABLE family_financial_accounts(account_id TEXT PRIMARY KEY,household_id TEXT,owner_user_id TEXT,
  label TEXT,opening_balance INTEGER DEFAULT 0,version INTEGER DEFAULT 1,is_archived INTEGER DEFAULT 0,
  created_at TEXT DEFAULT '2026-11-01',account_kind TEXT DEFAULT 'prepaid',origin TEXT DEFAULT 'member_created',sort_order INTEGER DEFAULT 0);
 CREATE TABLE prepaid_balance_alert_settings(account_scope TEXT,resource_key TEXT,household_id TEXT,owner_user_id TEXT,
  enabled INTEGER DEFAULT 1,threshold_jpy INTEGER DEFAULT 1000,alert_mode TEXT DEFAULT 'lower',upper_threshold_jpy INTEGER DEFAULT 10000,
  version INTEGER DEFAULT 3,PRIMARY KEY(account_scope,resource_key));
 CREATE TABLE family_prepaid_balance_journal(prepaid_account_id TEXT,household_id TEXT,delta_jpy INTEGER,effective_date TEXT,created_at INTEGER);
 CREATE TABLE family_member_prepaid_topups(request_id TEXT,prepaid_account_id TEXT,household_id TEXT,owner_user_id TEXT,amount_jpy INTEGER,effective_date TEXT,created_at INTEGER);
 CREATE TABLE family_member_prepaid_topup_corrections(correction_id TEXT,topup_request_id TEXT,household_id TEXT,
  before_account_id TEXT,after_account_id TEXT,before_amount_jpy INTEGER,after_amount_jpy INTEGER,
  before_effective_date TEXT,after_effective_date TEXT,revision INTEGER);
 CREATE TABLE family_points_prepaid_credits(prepaid_account_id TEXT,household_id TEXT,amount_jpy INTEGER);
 CREATE TABLE family_points_prepaid_refunds(prepaid_account_id TEXT,household_id TEXT,debited_prepaid_jpy INTEGER);
 `)
 sql.prepare('INSERT INTO homeflow_identity_links VALUES(?,?,?)').run(owner,householdId,'active')
 const queries=[]
 const db={prepare(query){
  const statement={args:[],bind(...args){
   assert.ok(args.length<=100,'D1 allows at most 100 bound parameters')
   this.args=args;return this
  }}
  statement.first=async()=>{queries.push(query);return sql.prepare(query).get(...statement.args)||null}
  statement.all=async()=>{queries.push(query);return {results:sql.prepare(query).all(...statement.args)}}
  statement.run=async()=>{throw Error('a read-only alert projection attempted a write')}
  return statement
 }}
 const legacy=(name,{user=owner,house=householdId,archived=0,balance=1000,anchor=0}={})=>{
  sql.prepare("INSERT INTO payment_sources(name,source_type,opening_balance,opening_date,opening_entry_id,is_archived) VALUES(?,'prepaid',?,'2026-11-10',?,?)")
   .run(name,balance,anchor,archived)
  sql.prepare("INSERT INTO family_legacy_owner_claims VALUES('payment_source',?,?,?)").run(name,house,user)
 }
 const member=(id,{user=owner,house=householdId,archived=0,balance=1000}={})=>{
  sql.prepare('INSERT INTO family_financial_accounts(account_id,household_id,owner_user_id,label,opening_balance,is_archived) VALUES(?,?,?,?,?,?)')
   .run(id,house,user,'Wallet '+id,balance,archived)
 }
 const setting=(scope,key,{user=owner,house=householdId,mode='lower',enabled=1}={})=>
  sql.prepare('INSERT INTO prepaid_balance_alert_settings(account_scope,resource_key,household_id,owner_user_id,alert_mode,enabled) VALUES(?,?,?,?,?,?)')
   .run(scope,key,house,user,mode,enabled)
 return {sql,db,queries,legacy,member,setting}
}

test('legacy current balances retain opening anchors, effective dates, rewards and self-transfer exclusion',async t=>{
 const {sql,db,legacy}=fixture(t)
 legacy('Suica',{anchor:1})
 const insert=sql.prepare('INSERT INTO entries(date,type,amount,payment_source,transfer_target,transfer_date,category) VALUES(?,?,?,?,?,?,?)')
 // ID at/before the opening anchor must be ignored despite a current date.
 insert.run(day,'expense',900,'Suica',null,null,'交通')
 insert.run('2026-11-09','expense',700,'Suica',null,null,'交通')
 insert.run('2026-11-11','expense',125,'Suica',null,null,'交通')
 insert.run('2026-11-11','income',40,'Suica',null,null,'ポイント還元')
 insert.run('2026-11-11','income',400,'Suica',null,null,'給与')
 insert.run('2026-11-09','transfer',300,'Bank','prepaid:Suica','2026-11-12','振替')
 insert.run('2026-11-12','transfer',250,'Suica','prepaid:Suica',null,'振替')
 insert.run('2026-11-12','transfer',80,'Suica','prepaid:Other',null,'振替')
 insert.run('2026-11-23','expense',500,'Suica',null,null,'交通')
 insert.run('2026-11-12','transfer',600,'Bank','prepaid:Suica','2026-11-23','振替')
 const compact=await legacyPrepaidAlertBalances(db,{keys:['Suica'],householdId,ownerUserId:owner,day})
 const report=await (await handlePrepaid({db,request:new Request('https://example.test/api/prepaid'),method:'GET',sub:''})).json()
 assert.equal(compact[0].balance,1135)
 assert.equal(compact[0].balance,report.cards.find(card=>card.name==='Suica').balance)
})

test('member projection matches full report across journals, topup corrections and point refunds',async t=>{
 const {sql,db,member}=fixture(t),a=accountId(1),b=accountId(2)
 member(a);member(b)
 sql.prepare('INSERT INTO family_prepaid_balance_journal VALUES(?,?,?,?,?)').run(a,householdId,-150,day,1)
 sql.prepare('INSERT INTO family_member_prepaid_topups VALUES(?,?,?,?,?,?,?)').run('topup',a,householdId,owner,500,day,1)
 sql.prepare('INSERT INTO family_member_prepaid_topup_corrections VALUES(?,?,?,?,?,?,?,?,?,?)')
  .run('correction','topup',householdId,a,b,500,300,day,day,1)
 sql.prepare('INSERT INTO family_points_prepaid_credits VALUES(?,?,?)').run(a,householdId,60)
 sql.prepare('INSERT INTO family_points_prepaid_refunds VALUES(?,?,?)').run(a,householdId,20)
 // A foreign household may never contribute to a balance, even for the same key.
 sql.prepare('INSERT INTO family_prepaid_balance_journal VALUES(?,?,?,?,?)').run(a,'other-home',90000,day,1)
 const compact=await memberPrepaidAlertBalances(db,{keys:[a,b],householdId,ownerUserId:owner})
 const report=await (await familyPrepaidReport({DB:db},{user_id:owner,household_id:householdId})).json()
 assert.deepEqual(compact.map(row=>row.balance),[890,1300])
 assert.deepEqual(compact.map(row=>row.balance),report.cards.map(row=>row.balance))
})

test('stale alert settings never expose another owner, household, archived or disabled wallet',async t=>{
 const {db,legacy,member,setting}=fixture(t)
 legacy('own');legacy('spouse',{user:spouse});legacy('foreign',{house:'other-home'});legacy('archived',{archived:1})
 member(accountId(1));member(accountId(2),{user:spouse});member(accountId(3),{house:'other-home'});member(accountId(4),{archived:1})
 for(const name of ['own','spouse','foreign','archived'])setting('legacy',name,{mode:'both'})
 for(const n of [1,2,3,4])setting('member',accountId(n),{mode:'upper'})
 member(accountId(5));setting('member',accountId(5),{enabled:0})
 const response=await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})
 assert.equal(response.status,200)
 assert.deepEqual((await response.json()).items,[
  {scope:'legacy',key:'own',name:'own',balance:1000,thresholdJpy:1000,mode:'both',upperThresholdJpy:10000,version:3},
  {scope:'member',key:accountId(1),name:'Wallet '+accountId(1),balance:1000,thresholdJpy:1000,mode:'upper',upperThresholdJpy:10000,version:3}
 ])
})

test('100 enabled legacy cards use five read statements, with no per-card owner query or UI history scans',async t=>{
 const {db,queries,legacy,setting}=fixture(t)
 for(let n=0;n<100;n++){legacy('card-'+n);setting('legacy','card-'+n)}
 const response=await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})
 assert.equal(response.status,200)
 assert.equal((await response.json()).items.length,100)
 assert.equal(queries.length,5)
 assert.equal(queries.filter(query=>query.includes('FROM entries')).length,1)
})

test('member-only alerts have three reads and empty settings stop after identity/settings',async t=>{
 const {db,queries,member,setting}=fixture(t)
 assert.deepEqual((await (await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})).json()).items,[])
 assert.equal(queries.length,2)
 for(let n=0;n<100;n++){member(accountId(n));setting('member',accountId(n))}
 queries.length=0
 const response=await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})
 assert.equal(response.status,200)
 assert.equal((await response.json()).items.length,100)
 assert.equal(queries.length,3)
})

test('unsafe balances and an incomplete legacy restore fail closed without emitting a balance',async t=>{
 const {sql,db,member,legacy,setting}=fixture(t),id=accountId(1)
 member(id);setting('member',id)
 // Fractional components must be rejected even if their combined sum is integral.
 sql.prepare('UPDATE family_financial_accounts SET opening_balance=1000.5 WHERE account_id=?').run(id)
 sql.prepare('INSERT INTO family_prepaid_balance_journal VALUES(?,?,?,?,?)').run(id,householdId,0.5,day,1)
 let response=await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})
 assert.equal(response.status,503)
 assert.deepEqual(await response.json(),{error:'personal_balance_unavailable'})
 sql.exec('DELETE FROM prepaid_balance_alert_settings')
 legacy('own');setting('legacy','own')
 sql.exec("UPDATE payment_sources SET opening_date='__restore_pending__'")
 response=await privatePrepaidAlertSnapshot({DB:db},{householdId,ownerUserId:owner})
 assert.equal(response.status,503)
 assert.deepEqual(await response.json(),{error:'legacy_balance_unavailable'})
})
