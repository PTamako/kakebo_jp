import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {handleR2Receipts} from '../functions/api/r2-receipts.js'

const jpeg=new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3,0xff,0xd9])
function fixture(){
 const sqlite=new DatabaseSync(':memory:')
 sqlite.exec("CREATE TABLE entries(id INTEGER PRIMARY KEY);INSERT INTO entries VALUES(4);"+
  'CREATE TABLE trash_items(item_type TEXT,item_id TEXT);'+
  'CREATE TABLE receipt_r2_state(entry_id INTEGER PRIMARY KEY,deleted INTEGER NOT NULL,size_bytes INTEGER,updated_at TEXT)')
 const db={prepare(sql){
  const bound=(args=[])=>({
   first:async()=>sqlite.prepare(sql).get(...args)||null,
   all:async()=>({results:sqlite.prepare(sql).all(...args)}),
   run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})
  })
  return {...bound(),bind:(...args)=>bound(args)}
 },async batch(statements){
  sqlite.exec('BEGIN');try{const out=[]
   for(const statement of statements)out.push(await statement.run())
   sqlite.exec('COMMIT');return out
  }catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const objects=new Map()
 let beforePut=null,afterPut=null
 const bucket={
  async put(key,body,options){
   if(beforePut)await beforePut()
   if(objects.has(key))return null
   const object={body:new Uint8Array(body),size:body.byteLength,
    httpMetadata:options.httpMetadata,customMetadata:options.customMetadata}
   objects.set(key,object)
   if(afterPut)await afterPut()
   return object
  },
  async head(key){return objects.get(key)||null},
  async get(key){const object=objects.get(key);return object?{...object,body:new Blob([object.body]).stream()}:null},
  async delete(keys){for(const key of Array.isArray(keys)?keys:[keys])objects.delete(key)}
 }
 const call=(method,body,headers={},segments=['4'])=>handleR2Receipts(new Request(
  'https://kakeibo.test/api/receipts/'+segments.join('/'),{method,headers,...(body===undefined?{}:{body})}),
  {RECEIPTS_R2:bucket},db,segments)
 return {sqlite,objects,call,setBeforePut:fn=>{beforePut=fn},setAfterPut:fn=>{afterPut=fn},bucket}
}

for(const phase of ['BeforePut','AfterPut'])test('a migration paused '+phase+' cannot reactivate another device deletion',async()=>{
 const f=fixture()
 try{
  let entered,release
  const writing=new Promise(resolve=>{entered=resolve})
  const continueUpload=new Promise(resolve=>{release=resolve})
  f['set'+phase](async()=>{entered();await continueUpload})
  const pending=f.call('PUT',jpeg,{'content-type':'image/jpeg','x-receipt-migration':'1'})
  await writing
  assert.equal((await f.call('DELETE')).status,200)
  assert.equal(f.sqlite.prepare('SELECT deleted FROM receipt_r2_state WHERE entry_id=4').get().deleted,1)
  release()
  const response=await pending
  assert.equal(response.status,409)
  assert.equal((await response.json()).code,'receipt_deletion_pending')
  assert.equal(f.sqlite.prepare('SELECT deleted FROM receipt_r2_state WHERE entry_id=4').get().deleted,1)
  assert.equal((await f.call('GET')).status,410)
  assert.deepEqual((await (await f.call('GET',undefined,{},[])).json()).items,[])
  if(phase==='BeforePut'){
   assert.equal(f.objects.size,1,'a late R2 write remains hidden behind the D1 tombstone')
   // Existing explicit cleanup can reconcile an interrupted delete; the
   // migration itself never performs a delete that could race a new upload.
   const cleanup=await f.call('POST',JSON.stringify({after:0}),{'content-type':'application/json'},['cleanup'])
   assert.equal(cleanup.status,200)
   assert.equal(f.objects.size,0)
  }
 }finally{f.sqlite.close()}
})

test('new and idempotent migration uploads remain usable, while explicit re-attachment can revive a deleted receipt',async()=>{
 const f=fixture()
 try{
  const headers={'content-type':'image/jpeg','x-receipt-migration':'1'}
  assert.equal((await f.call('PUT',jpeg,headers)).status,200)
  const retry=await f.call('PUT',jpeg,headers)
  assert.equal(retry.status,200)
  assert.equal((await retry.json()).already,true)
  assert.equal((await f.call('DELETE')).status,200)
  assert.equal((await f.call('PUT',jpeg,headers)).status,410)
  assert.equal((await f.call('PUT',jpeg,{'content-type':'image/jpeg'})).status,200)
  assert.equal(f.sqlite.prepare('SELECT deleted FROM receipt_r2_state WHERE entry_id=4').get().deleted,0)
  assert.equal((await f.call('GET')).status,200)
 }finally{f.sqlite.close()}
})
