// Read SQLite's schema metadata without scanning sqlite_master rows. D1's
// PRAGMA table_list reports no rows_read for this metadata operation. Results
// stay within the current call: never share financial data, promises or stale
// migration state between requests or database bindings.
const tableTypes=new Set(['table','virtual','shadow'])
export async function existingTables(db,names){
 if(!Array.isArray(names)||names.some(name=>typeof name!=='string'||!/^[a-z][a-z0-9_]*$/i.test(name)))
  throw Error('invalid_schema_table_name')
 if(!names.length)return new Set()
 const wanted=new Set(names)
 const sql=names.length===1?`PRAGMA table_list('${names[0]}')`:'PRAGMA table_list'
 const {results}=await db.prepare(sql).bind().all()
 if(!Array.isArray(results))throw Error('schema_metadata_unavailable')
 // sqlite_master describes main only. Views must not satisfy a table guard;
 // virtual/shadow tables retain sqlite_master's type='table' semantics.
 return new Set(results.filter(row=>row.schema==='main'&&tableTypes.has(row.type)&&wanted.has(row.name))
  .map(row=>row.name))
}
export async function hasTable(db,name){
 return (await existingTables(db,[name])).has(name)
}
