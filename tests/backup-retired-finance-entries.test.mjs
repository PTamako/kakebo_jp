import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {onRequest} from '../functions/api/[[path]].js'
import {restoreAtomic} from '../functions/api/restore-atomic.js'
import {prepareLinkedRestoreRows,validateBackup} from '../src/finance-tools.js'

function fixture(){
 const sqlite=new DatabaseSync(':memory:')
 sqlite.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
 const DB={prepare(sql){
  const statement=(args=[])=>({
   first:async()=>sqlite.prepare(sql).get(...args)||null,
   all:async()=>({results:sqlite.prepare(sql).all(...args)}),
   run:async()=>/^\s*SELECT\b/i.test(sql)
    ?{results:sqlite.prepare(sql).all(...args),success:true}
    :{meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)},success:true}
  })
  return {...statement(),bind:(...args)=>statement(args)}
 },async batch(statements){
  sqlite.exec('BEGIN')
  try{const result=[];for(const statement of statements)result.push(await statement.run())
   sqlite.exec('COMMIT');return result
  }catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const env={DB,AUTH_TOKEN:'isolated-backup-test-only'}
 const request=(path,method='GET',payload,session='')=>onRequest({
  env,params:{path:path.split('/')},request:new Request('https://kakeibo.test/api/'+path,{
   method,headers:{'content-type':'application/json','x-session':session},
   ...(payload===undefined?{}:{body:JSON.stringify(payload)})
  })
 })
 const snapshot=async()=>{
  const login=await request('auth/login','POST',{code:env.AUTH_TOKEN})
  assert.equal(login.status,200)
  const {session}=await login.json()
  const response=await request('backup-snapshot','GET',undefined,session)
  assert.equal(response.status,200,await response.clone().text())
  return response.json()
 }
 return {sqlite,DB,snapshot}
}

test('portable backup survives retired card/prepaid rows without deleting source approval evidence',async()=>{
 const source=fixture(),target=fixture()
 try{
  const insert=source.sqlite.prepare("INSERT INTO entries(id,date,amount,type,merchant,client_request_id) VALUES(?,'2026-11-20',?,'expense',?,?)")
  insert.run(1,0,'撤销过的卡消费','hfcard:retired-card-approval')
  insert.run(2,0,'撤销过的预付卡消费','hfprepaid:retired-prepaid-approval')
  insert.run(3,1700,'当前卡消费','hfcard:active-card-approval')
  insert.run(4,800,'当前预付卡消费','hfprepaid:active-prepaid-approval')
  insert.run(5,200,'现金消费','cash-active-request')
  source.sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE approval_evidence(entry_id INTEGER NOT NULL REFERENCES entries(id)); INSERT INTO approval_evidence VALUES(1),(2)')
  const before=source.sqlite.prepare('SELECT * FROM entries ORDER BY id').all()
  const backup=await source.snapshot()
  assert.doesNotThrow(()=>validateBackup(backup),'the same validation used by JSON and ZIP export must accept this snapshot')
  assert.deepEqual(backup.entries.map(row=>row.id),[3,4,5])
  assert.deepEqual(source.sqlite.prepare('SELECT * FROM entries ORDER BY id').all(),before,
   'export must keep cancellation placeholders and their source IDs unchanged')
  assert.deepEqual(source.sqlite.prepare('SELECT entry_id FROM approval_evidence ORDER BY entry_id').all().map(row=>row.entry_id),[1,2])
  const entries=await prepareLinkedRestoreRows(backup.entries,backup.entries,[])
  const restored=await restoreAtomic(target.DB,{...backup,entries})
  assert.equal(restored.created,3)
  assert.deepEqual(target.sqlite.prepare('SELECT amount FROM entries ORDER BY id').all().map(row=>row.amount),[1700,800,200])
  assert.equal(target.sqlite.prepare('SELECT COUNT(*) count FROM entries WHERE amount=0').get().count,0)
 }finally{source.sqlite.close();target.sqlite.close()}
})

test('portable backup does not silently hide unrelated invalid zero-amount entries',async()=>{
 const source=fixture()
 try{
  source.sqlite.exec("INSERT INTO entries(date,amount,type,merchant,client_request_id) VALUES('2026-11-20',0,'expense','需要核验的错误金额','ordinary-invalid-row')")
  const backup=await source.snapshot()
  assert.equal(backup.entries.length,1)
  assert.throws(()=>validateBackup(backup),/取引データ/)
 }finally{source.sqlite.close()}
})
