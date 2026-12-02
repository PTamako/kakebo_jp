// Runs only in a killable, credential-free child process. Never a live D1.
import {DatabaseSync, constants as C} from 'node:sqlite'
import {readFileSync, chmodSync} from 'node:fs'
import {createHash} from 'node:crypto'

const hash=x=>createHash('sha256').update(x).digest('hex')
const q=x=>'"'+String(x).replaceAll('"','""')+'"'
const fail=code=>{throw Error(code)}
const scalar=v=>typeof v==='bigint'?['integer',String(v)]:v instanceof Uint8Array?
 ['blob',Buffer.from(v).toString('base64')]:[typeof v,v]
const json=x=>JSON.stringify(x)
function query(db,sql,...args){const s=db.prepare(sql);s.setReadBigInts(true);return s.all(...args)}
const cols=(db,t)=>query(db,'PRAGMA table_xinfo('+q(t)+')').map(x=>x.name)
const rows=(db,t)=>query(db,'SELECT * FROM '+q(t))
const exists=(db,t)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(t)
let reportedSqlStart=false

function inspect(db){
 const schema=query(db,"SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name")
 const tables=[]
 for(const item of schema.filter(x=>x.type==='table')){
  // Ordinary tables, sqlite_sequence and implicit indexes are all retained.
  // Virtual tables cannot safely round-trip through D1's normal SQL export.
  if(/^CREATE\s+VIRTUAL\s+TABLE/i.test(item.sql||''))fail('UNSUPPORTED_VIRTUAL_TABLE')
  const columns=cols(db,item.name)
  const hashes=rows(db,item.name).map(row=>hash(json(columns.map(k=>scalar(row[k]))))).sort()
  tables.push({name:item.name,columns,rows:hashes.length,sha256:hash(hashes.join('\n'))})
 }
 const versions={}
 for(const table of ['schema_migrations','d1_migrations'])if(exists(db,table))
  versions[table]=rows(db,table).map(r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,scalar(v)])))
   .sort((a,b)=>json(a)<json(b)?-1:json(a)>json(b)?1:0)
 const result={schema,tables,versions,userVersion:Number(db.prepare('PRAGMA user_version').get().user_version),
  applicationId:Number(db.prepare('PRAGMA application_id').get().application_id)}
 return {...result,sha256:hash(json(result))}
}

function openSql(file,target){
 const db=new DatabaseSync(target,{enableForeignKeyConstraints:false,allowExtension:false})
 try{
  chmodSync(target,0o600)
  if(typeof db.setAuthorizer!=='function'||!db.limits)fail('SQLITE_RUNTIME_CAPABILITIES_REQUIRED')
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA max_page_count=65536; PRAGMA cache_size=-8192; PRAGMA hard_heap_limit=268435456;')
  db.limits.attach=0
  db.limits.length=32*1024*1024
  db.limits.sqlLength=128*1024*1024
  db.limits.vdbeOp=1000000
  const denied=new Set([C.SQLITE_ATTACH,C.SQLITE_DETACH,C.SQLITE_CREATE_VTABLE,C.SQLITE_DROP_VTABLE,
   C.SQLITE_CREATE_TEMP_TABLE,C.SQLITE_CREATE_TEMP_INDEX,C.SQLITE_CREATE_TEMP_VIEW,C.SQLITE_CREATE_TEMP_TRIGGER])
  db.setAuthorizer((action,a,b,database)=>{
   // This callback is invoked from inside the actual untrusted db.exec(),
   // so the parent deadline/test cannot accidentally measure only startup.
   if(!reportedSqlStart){reportedSqlStart=true;process.send?.({phase:'sqlite-start'})}
   if(denied.has(action)||database&&database!=='main')return C.SQLITE_DENY
   if(action===C.SQLITE_PRAGMA&&!['foreign_keys','defer_foreign_keys','user_version','application_id','encoding'].includes(String(a).toLowerCase()))return C.SQLITE_DENY
   if(action===C.SQLITE_FUNCTION&&['load_extension','readfile','writefile','eval'].includes(String(b).toLowerCase()))return C.SQLITE_DENY
   return C.SQLITE_OK
  })
  db.exec(readFileSync(file,'utf8'))
  db.setAuthorizer(null)
  if(db.isTransaction)fail('UNFINISHED_SQL_TRANSACTION')
  db.exec('PRAGMA foreign_keys=ON')
  if(db.prepare('PRAGMA integrity_check').all().some(x=>x.integrity_check!=='ok'))fail('SQLITE_INTEGRITY_FAILED')
  if(db.prepare('PRAGMA foreign_key_check').all().length)fail('FOREIGN_KEY_CHECK_FAILED')
  return db
 }catch(e){db.close();throw e}
}

function validateRelations(opened,config){
 const checks=[]
 const byName=new Map(opened.map(x=>[x.name,x]))
 const k=opened.find(x=>x.profile==='kakeibo'),h=opened.find(x=>x.profile==='homeflow')
 if(config.scope==='household-finance'&&(!k||!h))fail('KAKEIBO_AND_HOMEFLOW_REQUIRED')
 if(k){
  for(const t of ['homeflow_identity_links','family_financial_accounts','schema_migrations'])if(!exists(k.db,t))fail('KAKEIBO_SCHEMA_INCOMPLETE')
  if(!h)fail('HOMEFLOW_DEPENDENCY_MISSING')
  for(const t of ['users','households','household_members','household_approval_requests','household_approval_events'])if(!exists(h.db,t))fail('HOMEFLOW_SCHEMA_INCOMPLETE')
  const memberships=new Map(rows(h.db,'household_members').map(x=>[x.household_id+'\0'+x.user_id,x]))
  const users=new Set(rows(h.db,'users').map(x=>x.id))
  const identities=new Map(rows(k.db,'homeflow_identity_links').map(x=>[x.user_id,x]))
  for(const link of identities.values()){
   const member=memberships.get(link.household_id+'\0'+link.user_id)
   if(!users.has(link.user_id)||!member||member.role!==link.role)fail('CROSS_DATABASE_IDENTITY_MISMATCH')
  }
  let accounts=0
  for(const account of rows(k.db,'family_financial_accounts')){
   for(const field of ['owner_user_id','created_by_user_id','updated_by_user_id']){
    const identity=identities.get(account[field])
    if(!identity||identity.household_id!==account.household_id)fail('FINANCIAL_ACCOUNT_HOUSEHOLD_MISMATCH')
   }
   accounts++
  }
  checks.push({kind:'homeflow-identity-membership',checked:rows(k.db,'homeflow_identity_links').length})
  checks.push({kind:'financial-account-household-ownership',checked:accounts})
  const approvals=new Map(rows(h.db,'household_approval_requests').map(x=>[x.request_id,x]))
  const localProofs=new Map()
  for(const t of ['family_points_direct_personal_proofs','family_points_direct_asset_proofs','family_points_direct_asset_refund_proofs'])
   if(exists(k.db,t))for(const r of rows(k.db,t))localProofs.set(r.homeflow_request_id,r)
  let references=0,local=0
  for(const table of k.inventory.tables){
   const fields=table.columns.filter(x=>['homeflow_approval_id','homeflow_request_id'].includes(x))
   if(!fields.length)continue
   for(const row of rows(k.db,table.name))for(const field of fields){
    const id=row[field];if(!id)continue
    const proof=approvals.get(id)||localProofs.get(id)
    if(!proof)fail('CROSS_DATABASE_APPROVAL_MISSING')
    for(const key of ['household_id','payload_sha256','requester_user_id']){
     const other=key==='requester_user_id'?(proof.requester_user_id??proof.owner_user_id):proof[key]
     if(row[key]!==undefined&&other!==undefined&&row[key]!==other)fail('CROSS_DATABASE_APPROVAL_MISMATCH')
    }
    const proposal=field==='homeflow_approval_id'?(row.proposal_id??row.request_id):row.proposal_id
    const proofResource=approvals.has(id)?proof.resource_id:proof.proposal_id
    if(proposal&&proposal!==proofResource)fail('CROSS_DATABASE_RESOURCE_MISMATCH')
    if(approvals.has(id)){
     if(proof.target_app!=='kakebo')fail('CROSS_DATABASE_APPROVAL_TARGET_MISMATCH')
     if(row.approver_user_id!=null&&proof.approver_user_id!=null&&row.approver_user_id!==proof.approver_user_id)fail('CROSS_DATABASE_APPROVER_MISMATCH')
     references++
    }else local++
   }
  }
  checks.push({kind:'homeflow-approval-or-immutable-local-proof',checked:references,localProofReferences:local})
  const externalApps=new Set()
  for(const row of approvals.values())for(const field of ['source_app','target_app'])
   if(row[field]&&!['homeflow','kakebo'].includes(row[field]))externalApps.add(row[field])
  if(k.inventory.tables.some(t=>(t.name.startsWith('document_')||t.name.startsWith('family_document_'))&&t.rows>0))
   externalApps.add('jp-document-assistant')
  for(const app of externalApps){
   const dependency=config.externalDependencies?.find(x=>x.name===app)
   if(!dependency)fail('UNDECLARED_CROSS_APPLICATION_DEPENDENCY')
   if(dependency.recovery==='included'&&!(config.references||[]).some(r=>
    r.from?.database===app&&r.to?.database!==app||r.to?.database===app&&r.from?.database!==app))
    fail('INCLUDED_APPLICATION_PAIRING_RULE_REQUIRED')
   checks.push({kind:'cross-application-dependency',name:app,recovery:dependency.recovery})
  }
  // These contexts are intended to exist only inside one financial transaction.
  for(const t of k.inventory.tables.filter(x=>x.name.endsWith('_write_context')))
   if(t.rows!==0)fail('IN_FLIGHT_FINANCIAL_WRITE_CONTEXT')
 }
 for(const rule of config.references||[]){
  const from=byName.get(rule.from?.database),to=byName.get(rule.to?.database)
  if(!from||!to||!Array.isArray(rule.from.columns)||!Array.isArray(rule.to.columns)||
   !rule.from.columns.length||rule.from.columns.length!==rule.to.columns.length)fail('INVALID_EXTERNAL_REFERENCE_RULE')
  for(const [side,db] of [[rule.from,from.db],[rule.to,to.db]])
   if(!exists(db,side.table)||side.columns.some(c=>!cols(db,side.table).includes(c)))fail('EXTERNAL_REFERENCE_SCHEMA_MISMATCH')
  const key=(row,fields)=>json(fields.map(c=>scalar(row[c])))
  const targets=new Set(rows(to.db,rule.to.table).map(r=>key(r,rule.to.columns)))
  let checked=0
  for(const row of rows(from.db,rule.from.table)){
   if(rule.from.columns.some(c=>row[c]===null))continue
   if(!targets.has(key(row,rule.from.columns)))fail('EXTERNAL_REFERENCE_MISMATCH')
   checked++
  }
  checks.push({kind:'configured-cross-database-reference',name:rule.name,checked})
 }
 return checks
}

function validateObjects(opened,config){
 const counts={required:0,tombstones:0,pending:0}
 for(const binding of config.receiptBindings||[]){
  const source=opened.find(x=>x.name===binding.database),bucket=config.buckets.find(x=>x.name===binding.bucket)
  if(!source||!bucket)fail('RECEIPT_BINDING_MISSING')
  const objects=new Map(bucket.objects.map(x=>[x.key,x]))
  const requireObject=(key,size,sha,mime)=>{
   const object=objects.get(key)
   if(!object||size!=null&&Number(size)!==object.size||sha&&sha!==object.sha256||
    mime&&mime!==object.httpMetadata?.contentType)fail('RECEIPT_OBJECT_MISSING_OR_MISMATCHED')
   if(object.customMetadata?.sha256&&object.customMetadata.sha256!==object.sha256)fail('RECEIPT_METADATA_DIGEST_MISMATCH')
   counts.required++
  }
  const db=source.db
  if(binding.kind==='kakeibo-receipts'){
   if(exists(db,'receipt_r2_state'))for(const r of rows(db,'receipt_r2_state')){
    if(Number(r.deleted)===1){counts.tombstones++;continue}
    const active=exists(db,'entries')&&db.prepare('SELECT 1 FROM entries WHERE id=?').get(r.entry_id)
    const trashed=exists(db,'trash_items')&&db.prepare("SELECT 1 FROM trash_items WHERE item_type='entry' AND item_id=?").get(String(r.entry_id))
    if(!active&&!trashed)fail('LEGACY_RECEIPT_LEDGER_REFERENCE_MISSING')
    requireObject('receipts/v1/'+r.entry_id,r.size_bytes)
   }
   if(exists(db,'family_member_receipts'))for(const r of rows(db,'family_member_receipts')){
    if(r.state==='ready'){
     const [kind,id,...extra]=String(r.receipt_ref).split(':')
     let owned=false
     const sources=kind==='request'?[['family_card_purchase_intents','request_id','requester_user_id'],['family_prepaid_action_intents','request_id','requester_user_id']]:
      kind==='proposal'?[['family_shared_mutation_intents','proposal_id','requester_user_id']]:
      kind==='entry'?[['family_legacy_card_spends','entry_id','actor_user_id'],['family_shared_mutation_applied','entry_id','requester_user_id'],
       ['family_card_purchase_applied','entry_id','requester_user_id'],['family_prepaid_actions_applied','entry_id','requester_user_id']]:[]
     if(!extra.length)for(const [table,column,owner] of sources)if(exists(db,table)){
      const source=db.prepare('SELECT * FROM '+q(table)+' WHERE '+q(column)+'=? AND household_id=? AND '+q(owner)+'=?').get(id,r.household_id,r.owner_user_id)
      if(source){
       if(table==='family_prepaid_action_intents'&&source.action!=='spend')continue
       if(table==='family_prepaid_actions_applied'&&source.action!=='spend')continue
       if(table==='family_shared_mutation_applied'&&source.action!=='create')continue
       if(table==='family_shared_mutation_intents'&&!['create','update'].includes(source.operation))continue
       owned=true;break
      }
     }
     if(!owned)fail('MEMBER_RECEIPT_OWNER_REFERENCE_MISMATCH')
     requireObject('member/v1/'+hash(r.household_id+'\0'+r.owner_user_id).slice(0,32)+'/'+r.receipt_id,r.size_bytes,r.sha256,r.content_type)
    }
    else if(['purged','purge_pending'].includes(r.state))counts.tombstones++
    else counts.pending++
   }
   const attachments=exists(db,'family_shared_entry_attachments')?rows(db,'family_shared_entry_attachments'):[]
   const retiredResources=new Set(exists(db,'family_shared_entry_registry')?rows(db,'family_shared_entry_registry')
    .filter(r=>['purged','purge_pending'].includes(r.state)).map(r=>r.resource_id):[])
   const retired=new Set(attachments.filter(r=>['purged','purge_pending'].includes(r.state)||retiredResources.has(r.resource_id)).map(r=>r.object_id))
   for(const r of attachments){
    if(retired.has(r.object_id))counts.tombstones++
    else if(r.state==='ready')requireObject('shared/v1/'+r.resource_id+'/'+r.object_id,r.size_bytes,r.sha256,r.content_type)
    else counts.pending++
   }
   if(exists(db,'family_legacy_shared_receipt_copies'))for(const r of rows(db,'family_legacy_shared_receipt_copies')){
    // A completed shared purge supersedes an immutable historical copy journal.
    if(r.state==='verified'&&!retired.has(r.object_id))requireObject('shared/v1/'+r.resource_id+'/'+r.object_id,r.size_bytes,r.byte_sha256,r.content_type)
   }
  }else if(binding.kind==='homeflow-media'){
   if(exists(db,'media_assets'))for(const r of rows(db,'media_assets'))requireObject(r.storage_key,r.byte_size,null,r.mime_type)
  }else fail('UNKNOWN_RECEIPT_BINDING')
 }
 for(const source of opened){
  if(source.profile==='kakeibo'&&!config.receiptBindings?.some(x=>x.database===source.name&&x.kind==='kakeibo-receipts'))fail('KAKEIBO_RECEIPT_BUCKET_REQUIRED')
  if(source.profile==='homeflow'&&exists(source.db,'media_assets')&&rows(source.db,'media_assets').length&&
   !config.receiptBindings?.some(x=>x.database===source.name&&x.kind==='homeflow-media'))fail('HOMEFLOW_MEDIA_BUCKET_REQUIRED')
 }
 return counts
}

if(process.send)process.once('message',workerData=>{
 const opened=[]
 let result
 try{
  for(const item of workerData.databases){
   const db=openSql(item.file,item.target),inventory=inspect(db)
   opened.push({...item,db,inventory})
   if(item.expected&&json(item.expected)!==json(inventory))fail('DATABASE_INVENTORY_MISMATCH')
  }
  const relations=validateRelations(opened,workerData.config)
  const receipts=validateObjects(opened,workerData.config)
  result={ok:true,databases:opened.map(({name,inventory})=>({name,inventory})),relations,receipts}
 }catch(e){
  // SQLite errors can contain actual SQL or account names. Never return them.
  const safe=/^[A-Z][A-Z0-9_]{3,80}$/.test(e?.message||'')?e.message:'UNSAFE_OR_INVALID_SQL_EXPORT'
  result={ok:false,code:safe}
 }finally{for(const item of opened)item.db.close()}
 process.send(result,()=>process.exit(0))
})
