import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existingTables,hasTable} from '../functions/api/schema-metadata.js'

function fixture(t){
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 const queries=[]
 const db={prepare(query){return {bind(){return {all:async()=>{
  queries.push(query)
  return {results:sql.prepare(query).all()}
 }}}}}}
 return {sql,db,queries}
}

test('metadata table guards preserve main-schema table semantics and ignore views/temp tables',async t=>{
 const {sql,db,queries}=fixture(t)
 sql.exec('CREATE TABLE real_table(id INTEGER); CREATE VIEW only_view AS SELECT * FROM real_table; CREATE TEMP TABLE only_temp(id INTEGER)')
 const names=['real_table','only_view','only_temp','missing']
 const expected=sql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name)
 assert.deepEqual([...await existingTables(db,names)],expected)
 assert.equal(queries.length,1,'several guards share one metadata query')
 for(const name of names)assert.equal(await hasTable(db,name),expected.includes(name))
})

test('metadata is fresh after a migration and never shared across database bindings',async t=>{
 const a=fixture(t),b=fixture(t)
 assert.equal(await hasTable(a.db,'account_effects'),false)
 a.sql.exec('CREATE TABLE account_effects(id INTEGER)')
 assert.equal(await hasTable(a.db,'account_effects'),true)
 assert.equal(await hasTable(b.db,'account_effects'),false)
 a.sql.exec('DROP TABLE account_effects')
 assert.equal(await hasTable(a.db,'account_effects'),false)
})

test('metadata failures are visible and untrusted identifiers cannot change a query',async t=>{
 const {sql,db,queries}=fixture(t)
 sql.exec('CREATE TABLE protected_table(id INTEGER)')
 for(const name of ["protected_table'); DROP TABLE protected_table; --",'',null])
  await assert.rejects(()=>hasTable(db,name),/invalid_schema_table_name/)
 assert.equal(queries.length,0)
 assert.equal(await hasTable(db,'protected_table'),true)
 const missingResult={prepare(){return {bind(){return {all:async()=>({})}}}}}
 await assert.rejects(()=>hasTable(missingResult,'protected_table'),/schema_metadata_unavailable/)
 const failed={prepare(){throw Error('database_unavailable')}}
 await assert.rejects(()=>hasTable(failed,'protected_table'),/database_unavailable/)
})
