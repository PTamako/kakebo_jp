import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {onRequest} from '../functions/api/[[path]].js'
import {postDueVariableRecurring} from '../functions/api/variable-recurring-auto.js'

const token='c'.repeat(64)
const planId='11111111-1111-4111-8111-111111111111'
const expected={sourceType:'standard',statGroup:'card',closingDay:10,isArchived:0}
async function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close())
 sql.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,description TEXT);
  CREATE TABLE device_sessions(token_hash TEXT PRIMARY KEY,expires_at INTEGER);
  CREATE TABLE payment_sources(name TEXT PRIMARY KEY,sort_order INTEGER DEFAULT 0,
   is_default INTEGER DEFAULT 0,closing_day INTEGER,source_type TEXT DEFAULT 'standard',
   stat_group TEXT DEFAULT 'card',opening_balance INTEGER DEFAULT 0,
   opening_date TEXT DEFAULT '',opening_entry_id INTEGER DEFAULT 0,is_archived INTEGER DEFAULT 0);
  CREATE TABLE entries(id INTEGER PRIMARY KEY,date TEXT,time TEXT,amount INTEGER,
   category TEXT,merchant TEXT,note TEXT,raw TEXT,type TEXT,client_request_id TEXT UNIQUE,
   payment_source TEXT,transfer_target TEXT);
  CREATE TABLE merchant_rules(keyword TEXT PRIMARY KEY,category TEXT,payment_source TEXT);
  CREATE TABLE recurring_plans(id TEXT PRIMARY KEY,payment_source TEXT,enabled INTEGER);
  CREATE TABLE trash_items(item_type TEXT,item_id TEXT);
  CREATE TABLE card_bills(payment_source TEXT,bill_month TEXT,PRIMARY KEY(payment_source,bill_month));
  INSERT INTO payment_sources(name,closing_day,is_default) VALUES('旧カード',10,1);`)
 sql.exec(readFileSync(new URL('../migrations/0109_variable_recurring_bills.sql',import.meta.url),'utf8'))
 const hash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex')
 sql.prepare('INSERT INTO device_sessions VALUES(?,?)').run(hash,Date.now()+3600000)
 const stmt=(query,args=[])=>({
  bind(...values){return stmt(query,values)},
  async first(){return sql.prepare(query).get(...args)||null},
  async all(){return {results:sql.prepare(query).all(...args)}},
  async run(){return {meta:{changes:sql.prepare(query).run(...args).changes}}},
  async execute(){return /^\s*SELECT\b/i.test(query)?this.all():this.run()}
 })
 const db={prepare:query=>stmt(query),async batch(statements){
  sql.exec('BEGIN IMMEDIATE')
  try{const out=[];for(const s of statements)out.push(await s.execute());sql.exec('COMMIT');return out}
  catch(error){sql.exec('ROLLBACK');throw error}
 }}
 const call=async(path,body,method='POST')=>{
  const response=await onRequest({env:{DB:db,AUTH_TOKEN:'test-only'},params:{path:path.split('/')},
   request:new Request('https://kakeibo-f17.pages.dev/api/'+path,{method,
    headers:{'content-type':'application/json','x-session':token},body:JSON.stringify(body)})})
  return {...await response.json(),status:response.status}
 }
 const createPlan=async(extra={})=>call('variable-recurring',{
  id:planId,name:'電気料金',category:'光熱費',paymentSource:'旧カード',
  startMonth:'2026-11',intervalMonths:1,budgetJpy:null,enabled:true,...extra
 })
 const createBill=async(extra={})=>call('variable-recurring/'+planId+'/bill',{
  periodMonth:'2026-11',amountJpy:3200,billDate:null,expenseDate:'2026-11-20',
  paidDate:null,serviceStart:null,serviceEnd:null,...extra
 })
 const confirm=()=>call('variable-recurring/'+planId+'/confirm',{periodMonth:'2026-11'})
 return {sql,db,call,createPlan,createBill,confirm}
}

for(const route of ['update','rename'])test('actual API: '+route+' retains the variable plan source and future posting',async t=>{
 const f=await fixture(t)
 assert.equal((await f.createPlan()).status,201)
 assert.equal((await f.createBill()).status,200)
 const body=route==='rename'?{oldName:'旧カード',newName:'新カード'}:
  {oldName:'旧カード',name:'新カード',sourceType:'standard',statGroup:'card',expected}
 assert.equal((await f.call('payment-sources/'+route,body)).status,200)
 assert.equal(f.sql.prepare('SELECT payment_source FROM variable_recurring_plans').get().payment_source,'新カード')
 assert.deepEqual(await postDueVariableRecurring(f.db,{today:'2026-11-20'}),
  {checked:1,created:1,skipped:0,failed:0})
 assert.equal(f.sql.prepare('SELECT payment_source FROM entries').get().payment_source,'新カード')
})

test('actual API: an enabled variable plan blocks card archive and removal',async t=>{
 const f=await fixture(t);await f.createPlan()
 assert.equal((await f.call('payment-sources/archive',{name:'旧カード',archived:true})).status,409)
 assert.equal((await f.call('payment-sources/remove',{name:'旧カード'})).status,409)
 assert.equal(f.sql.prepare('SELECT is_archived FROM payment_sources').get().is_archived,0)
})

test('actual API: a disabled variable plan permits archive, but keeps its source from deletion',async t=>{
 const f=await fixture(t);await f.createPlan()
 f.sql.exec('UPDATE variable_recurring_plans SET enabled=0')
 assert.equal((await f.call('payment-sources/archive',{name:'旧カード',archived:true})).status,200)
 assert.equal((await f.call('payment-sources/remove',{name:'旧カード'})).status,409)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM payment_sources').get().n,1)
})

for(const mutation of ["UPDATE payment_sources SET is_archived=1","DELETE FROM payment_sources"])
test('actual API: an old variable draft cannot post after its source is unavailable: '+mutation,async t=>{
 const f=await fixture(t);await f.createPlan();await f.createBill();f.sql.exec(mutation)
 assert.equal((await f.confirm()).status,409)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,0)
 assert.equal(f.sql.prepare('SELECT status FROM variable_recurring_bills').get().status,'draft')
})

test('actual API: archiving a source between validation and posting does not create a ledger row',async t=>{
 const f=await fixture(t);await f.createPlan();await f.createBill()
 const batch=f.db.batch.bind(f.db)
 f.db.batch=async statements=>{f.sql.exec('UPDATE payment_sources SET is_archived=1');return batch(statements)}
 assert.equal((await f.confirm()).status,409)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM entries').get().n,0)
 assert.equal(f.sql.prepare('SELECT status FROM variable_recurring_bills').get().status,'draft')
})

test('actual API: a concurrent variable plan prevents card deletion and leaves merchant rules intact',async t=>{
 const f=await fixture(t)
 f.sql.exec("INSERT INTO merchant_rules VALUES('電気',NULL,'旧カード')")
 const batch=f.db.batch.bind(f.db)
 f.db.batch=async statements=>{
  await f.createPlan()
  return batch(statements)
 }
 assert.equal((await f.call('payment-sources/remove',{name:'旧カード'})).status,409)
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM payment_sources').get().n,1)
 assert.equal(f.sql.prepare('SELECT payment_source FROM merchant_rules').get().payment_source,'旧カード')
})

test('actual API: a variable plan stores the validated canonical card name',async t=>{
 const f=await fixture(t)
 assert.equal((await f.createPlan({paymentSource:' 旧カード '})).status,201)
 assert.equal(f.sql.prepare('SELECT payment_source FROM variable_recurring_plans').get().payment_source,'旧カード')
})

test('actual API: a bill posted while the editor saves returns a conflict instead of acknowledging an unsaved amount',async t=>{
 const f=await fixture(t);await f.createPlan();await f.createBill()
 const prepare=f.db.prepare.bind(f.db)
 let raced=false
 f.db.prepare=query=>{
  const prepared=prepare(query)
  if(!query.startsWith('INSERT INTO variable_recurring_bills '))return prepared
  return {...prepared,bind(...args){
   const bound=prepared.bind(...args)
   return {...bound,async run(){
    if(!raced){raced=true;assert.equal((await f.confirm()).status,200)}
    return bound.run()
   }}
  }}
 }
 assert.equal((await f.createBill({amountJpy:4200})).status,409)
 assert.equal(f.sql.prepare('SELECT amount FROM entries').get().amount,3200)
 assert.deepEqual({...f.sql.prepare('SELECT status,amount_jpy FROM variable_recurring_bills').get()},
  {status:'posted',amount_jpy:3200})
})
