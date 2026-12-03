import test from 'node:test'
import assert from 'node:assert/strict'
import {promises as fs,readFileSync,readdirSync} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {FORMAT,packBundle,verifyBundle,restoreLocal,sha256,inspectDatabases} from '../scripts/lib/disaster-recovery.mjs'
import {captureBundle} from '../scripts/lib/disaster-recovery-capture.mjs'

const password='isolated-test-password-2026-only'
const q=s=>'"'+s.replaceAll('"','""')+'"'
function dump(db){
 const schema=db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all()
 const tables=schema.filter(x=>x.type==='table'&&x.name!=='sqlite_sequence')
 const sql=['PRAGMA foreign_keys=OFF;',...tables.map(x=>x.sql+';')]
 for(const t of schema.filter(x=>x.type==='table')){
  if(t.name==='sqlite_sequence')sql.push('DELETE FROM sqlite_sequence;')
  const columns=db.prepare('PRAGMA table_xinfo('+q(t.name)+')').all().filter(x=>x.hidden===0).map(x=>x.name)
  const statement=db.prepare('SELECT * FROM '+q(t.name));statement.setReadBigInts(true)
  const literal=x=>x===null?'NULL':typeof x==='bigint'?String(x):typeof x==='number'?String(x):
   x instanceof Uint8Array?"X'"+Buffer.from(x).toString('hex')+"'":"'"+x.replaceAll("'","''")+"'"
  for(const row of statement.all())sql.push('INSERT INTO '+q(t.name)+'('+columns.map(q)+') VALUES('+columns.map(c=>literal(row[c])).join(',')+');')
 }
 for(const item of schema.filter(x=>x.type!=='table'&&x.sql))sql.push(item.sql+';')
 sql.push('PRAGMA user_version='+db.prepare('PRAGMA user_version').get().user_version+';')
 return sql.join('\n')
}
function fullKakeibo(){
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
 // The consolidated core is current; every subsequent finance migration is
 // replayed verbatim, by complete filename (there are historical duplicate numbers).
 for(const file of readdirSync(new URL('../migrations/',import.meta.url)).filter(x=>x.endsWith('.sql')&&
  (/^000[123]_/.test(x)||Number(x.slice(0,4))>=22)).sort())
  db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'))
 return db
}
function homeflow(){
 const db=new DatabaseSync(':memory:')
 db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,password_verifier TEXT NOT NULL);
 CREATE TABLE households(id TEXT PRIMARY KEY);
 CREATE TABLE household_members(household_id TEXT REFERENCES households(id),user_id TEXT REFERENCES users(id),role TEXT,PRIMARY KEY(household_id,user_id));
 CREATE TABLE household_approval_requests(request_id TEXT PRIMARY KEY,household_id TEXT,requester_user_id TEXT,approver_user_id TEXT,target_app TEXT,resource_id TEXT,payload_sha256 TEXT,status TEXT,
  FOREIGN KEY(household_id,requester_user_id) REFERENCES household_members(household_id,user_id));
 CREATE TABLE household_approval_events(event_id TEXT PRIMARY KEY,request_id TEXT REFERENCES household_approval_requests(request_id),action TEXT);
 CREATE TRIGGER immutable_approval_event BEFORE DELETE ON household_approval_events BEGIN SELECT RAISE(ABORT,'immutable');END;
 INSERT INTO users VALUES('owner','test-only'),('member','test-only');
 INSERT INTO households VALUES('household-test');
 INSERT INTO household_members VALUES('household-test','owner','owner'),('household-test','member','member');`)
 return db
}
async function fixture(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'kakeibo-dr-test-'))
 const k=fullKakeibo(),h=homeflow(),bytes=Buffer.from('test-only-image-content')
 const digest=sha256(bytes),receipt='7'.repeat(32)
 k.exec(`INSERT INTO homeflow_identity_links VALUES('owner','household-test','owner','Owner','active',1),('member','household-test','member','Member','active',1);
 INSERT INTO family_financial_accounts(account_id,household_id,owner_user_id,label,account_kind,origin,created_by_user_id,updated_by_user_id)
 VALUES('${'a'.repeat(32)}','household-test','member','Member private account','credit_card','member_created','member','member');
 INSERT INTO entries(id,date,amount,type,client_request_id) VALUES(7,'2026-12-02',0,'expense','hfcard:retired-approval'),(80,'2026-12-02',100,'expense','ordinary-entry');
 INSERT INTO receipt_r2_state(entry_id,deleted,size_bytes) VALUES(7,1,${bytes.length}),(80,0,${bytes.length});
 INSERT INTO family_card_purchase_intents(request_id,household_id,requester_user_id,account_id,account_version,payload_sha256,payload_cipher,payload_iv,idempotency_hash,status,created_at,expires_at,homeflow_approval_id,submitted_at)
 VALUES('${'b'.repeat(32)}','household-test','member','${'a'.repeat(32)}',1,'${'c'.repeat(64)}','encrypted-payload-test','iv-test','${'f'.repeat(64)}','submitted',1,2,'33333333-3333-4333-8333-333333333333',1);
 INSERT INTO family_member_receipts(receipt_id,household_id,owner_user_id,receipt_ref,receipt_date,merchant,idempotency_hash,content_type,size_bytes,sha256,state,created_at,updated_at)
 VALUES('${receipt}','household-test','member','request:${'b'.repeat(32)}','2026-12-02','Private receipt','${'e'.repeat(64)}','image/jpeg',${bytes.length},'${digest}','ready',1,1);
 CREATE TABLE future_finance_audit(id INTEGER PRIMARY KEY,homeflow_request_id TEXT,household_id TEXT,requester_user_id TEXT,payload_sha256 TEXT,big_integer INTEGER,blob_value BLOB);
 INSERT INTO future_finance_audit VALUES(1,'approval-test','household-test','member','${'d'.repeat(64)}',9223372036854775806,X'0001ff');
 CREATE TRIGGER future_finance_audit_no_delete BEFORE DELETE ON future_finance_audit BEGIN SELECT RAISE(ABORT,'immutable');END;
 PRAGMA user_version=113;`)
 h.exec(`INSERT INTO household_approval_requests VALUES('approval-test','household-test','member','owner','kakebo','proposal-test','${'d'.repeat(64)}','applied');
 INSERT INTO household_approval_requests VALUES('33333333-3333-4333-8333-333333333333','household-test','member','owner','kakebo','${'b'.repeat(32)}','${'c'.repeat(64)}','pending');
 INSERT INTO household_approval_events VALUES('event-test','approval-test','applied');`)
 const key='member/v1/'+sha256('household-test\0member').slice(0,32)+'/'+receipt
 const config={format:FORMAT,version:1,scope:'household-finance',
  writeFreeze:{confirmed:true,windowId:'isolated-test-window',startedAt:'2026-12-02T00:00:00.000Z'},
  requiredSecrets:['KAKEIBO_FAMILY_PENDING_KEY','KAKEIBO_SSO_ENCRYPTION_KEY'],
  externalDependencies:[{name:'homeflow',recovery:'included',reason:'Account ownership and approval journal'}],
  databases:[{name:'kakeibo',sourceId:'11111111-1111-4111-8111-111111111111',profile:'kakeibo',sqlFile:'kakeibo.sql'},
   {name:'homeflow',sourceId:'22222222-2222-4222-8222-222222222222',profile:'homeflow',sqlFile:'homeflow.sql'}],
  buckets:[{name:'receipts',sourceName:'kakeibo-receipts',inventoryComplete:true,objects:
   ['receipts/v1/7','receipts/v1/80',key,'../untrusted-key'].map(key=>({key,file:'receipt.bin',size:bytes.length,sha256:digest,
    httpMetadata:{contentType:'image/jpeg'},customMetadata:{sha256:digest}}))}],
  receiptBindings:[{database:'kakeibo',bucket:'receipts',kind:'kakeibo-receipts'}],references:[]}
 await fs.writeFile(path.join(root,'kakeibo.sql'),dump(k));await fs.writeFile(path.join(root,'homeflow.sql'),dump(h))
 await fs.writeFile(path.join(root,'receipt.bin'),bytes)
 return {root,k,h,config,bytes,async close(){k.close();h.close();await fs.rm(root,{recursive:true,force:true})}}
}

test('full finance schema, identity ownership, approvals, retired zero rows, sequence, BLOB/int64 and private/tombstoned R2 survive encrypted isolated restore',async()=>{
 const f=await fixture()
 try{
  const bundle=path.join(f.root,'sealed'),restored=path.join(f.root,'restored')
  const result=await packBundle(f.config,password,bundle,{root:f.root})
  assert.equal(result.databases,2);assert.ok(result.tables>=131);assert.equal(result.objects,4)
  assert.equal(result.productionCutoverAuthorized,false)
  const raw=await fs.readFile(path.join(bundle,'manifest.enc'))
  assert.equal(raw.includes(Buffer.from('Member private account')),false)
  assert.equal(raw.includes(Buffer.from('homeflow')),false)
  assert.equal((await fs.stat(bundle)).mode&0o777,0o700)
  assert.equal((await fs.stat(path.join(bundle,'manifest.enc'))).mode&0o777,0o600)
  assert.deepEqual(await verifyBundle(bundle,password),result)
  assert.deepEqual(await restoreLocal(bundle,password,restored),result)
  const db=new DatabaseSync(path.join(restored,'kakeibo.sqlite'))
  try{
   const read=db.prepare('SELECT big_integer,blob_value FROM future_finance_audit');read.setReadBigInts(true)
   const row=read.get();assert.equal(row.big_integer,9223372036854775806n);assert.deepEqual(Buffer.from(row.blob_value),Buffer.from([0,1,255]))
   assert.equal(db.prepare('SELECT owner_user_id FROM family_financial_accounts').get().owner_user_id,'member')
   assert.equal(db.prepare('SELECT amount FROM entries WHERE id=7').get().amount,0)
   assert.equal(db.prepare('SELECT deleted FROM receipt_r2_state WHERE entry_id=7').get().deleted,1)
   assert.equal(db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get('entries').seq,80)
   assert.throws(()=>db.exec('DELETE FROM future_finance_audit'),/immutable/)
   // Compare the entire trigger inventory, including newly added owner guards.
   const triggers=database=>database.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all()
   assert.deepEqual(triggers(db),triggers(f.k))
   assert.ok(triggers(db).some(row=>row.name==='trg_credit_card_spending_alert_config_owner'))
   assert.equal(db.prepare('PRAGMA user_version').get().user_version,113)
   assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
  const objects=JSON.parse(await fs.readFile(path.join(restored,'r2-objects.json'),'utf8'))
  const odd=objects.find(x=>x.key==='../untrusted-key');assert.match(odd.file,/^objects\/data-\d{6}\.enc\.object$/)
  assert.deepEqual(await fs.readFile(path.join(restored,odd.file)),f.bytes)
  const marker=JSON.parse(await fs.readFile(path.join(restored,'LOCAL_VERIFIED.json'),'utf8'))
  assert.equal(marker.state,'LOCAL_ISOLATED_RESTORE_VERIFIED');assert.equal(marker.networkRestoreImplemented,false)
  await assert.rejects(restoreLocal(bundle,password,restored),/OUTPUT_ALREADY_EXISTS/)
 }finally{await f.close()}
})

test('wrong password, modified encrypted blob, and extra bundle files cannot produce a publishable restore',async()=>{
 const f=await fixture()
 try{
  const bundle=path.join(f.root,'sealed'),out=path.join(f.root,'restored')
  await packBundle(f.config,password,bundle,{root:f.root})
  await assert.rejects(restoreLocal(bundle,'wrong-password-000000',out),/AUTHENTICATION_FAILED/)
  assert.equal(await fs.stat(out).then(()=>true,()=>false),false)
  const file=path.join(bundle,'data-000001.enc'),bytes=await fs.readFile(file);bytes[35]^=1;await fs.writeFile(file,bytes)
  await assert.rejects(restoreLocal(bundle,password,out),/AUTHENTICATION_FAILED/)
  assert.equal(await fs.stat(out).then(()=>true,()=>false),false)
  bytes[35]^=1;await fs.writeFile(file,bytes);await fs.writeFile(path.join(bundle,'unlisted.txt'),'extra')
  await assert.rejects(verifyBundle(bundle,password),/UNEXPECTED_OR_MISSING_BUNDLE_FILE/)
  assert.equal((await fs.readdir(f.root)).some(x=>x.startsWith('.kakeibo-dr-incomplete-')),false)
 }finally{await f.close()}
})

test('missing HomeFlow, mismatched member/approval, missing active receipt and partial bucket are refused before publish',async()=>{
 const f=await fixture()
 try{
  const run=c=>packBundle(c,password,path.join(f.root,'bad'),{root:f.root})
  const missing=structuredClone(f.config);missing.databases.pop()
  await assert.rejects(run(missing),/KAKEIBO_AND_HOMEFLOW_REQUIRED/)
  const partial=structuredClone(f.config);partial.buckets[0].inventoryComplete=false
  await assert.rejects(run(partial),/COMPLETE_R2_INVENTORY_REQUIRED/)
  const image=structuredClone(f.config);image.buckets[0].objects=image.buckets[0].objects.filter(x=>x.key!=='receipts/v1/80')
  await assert.rejects(run(image),/RECEIPT_OBJECT_MISSING_OR_MISMATCHED/)
  f.h.exec("UPDATE household_members SET role='owner' WHERE user_id='member'")
  await fs.writeFile(path.join(f.root,'homeflow.sql'),dump(f.h))
  await assert.rejects(run(f.config),/CROSS_DATABASE_IDENTITY_MISMATCH/)
  f.h.exec("UPDATE household_members SET role='member' WHERE user_id='member'; UPDATE household_approval_requests SET payload_sha256='wrong-digest'")
  await fs.writeFile(path.join(f.root,'homeflow.sql'),dump(f.h))
  await assert.rejects(run(f.config),/CROSS_DATABASE_APPROVAL_MISMATCH/)
  assert.equal(await fs.stat(path.join(f.root,'bad')).then(()=>true,()=>false),false)
 }finally{await f.close()}
})

test('SQL ATTACH, VACUUM INTO, writable_schema, extension, unsafe symlinks and invalid foreign keys fail closed',async()=>{
 const f=await fixture()
 try{
  const secret=path.join(f.root,'outside-secret.txt');await fs.writeFile(secret,'do-not-touch')
  for(const sql of ["ATTACH DATABASE '"+secret+"' AS outside;", "VACUUM INTO '"+secret+"';",
   'PRAGMA writable_schema=ON;',"SELECT load_extension('/tmp/evil');",
   'CREATE TABLE p(id INTEGER PRIMARY KEY);CREATE TABLE c(p INTEGER REFERENCES p(id));INSERT INTO c VALUES(9);']){
   await fs.writeFile(path.join(f.root,'attack.sql'),sql)
   await assert.rejects(inspectDatabases([{name:'attack',profile:'generic',file:path.join(f.root,'attack.sql'),target:path.join(f.root,'attack-'+sha256(sql)+'.sqlite')}],
    {scope:'component',buckets:[],receiptBindings:[],references:[]}),/UNSAFE_OR_INVALID_SQL_EXPORT|FOREIGN_KEY_CHECK_FAILED/)
  }
  assert.equal(await fs.readFile(secret,'utf8'),'do-not-touch')
  await fs.symlink(path.join(f.root,'kakeibo.sql'),path.join(f.root,'linked.sql'))
  const config=structuredClone(f.config);config.databases[0].sqlFile='linked.sql'
  await assert.rejects(packBundle(config,password,path.join(f.root,'bad'),{root:f.root}),/UNSAFE_SOURCE_PATH/)
  const hostile={...config,databases:config.databases.map((d,i)=>i?d:{...d,sqlFile:'../outside.sql'})}
  await assert.rejects(packBundle(hostile,password,path.join(f.root,'bad'),{root:f.root}),/UNSAFE_SOURCE_PATH/)
 }finally{await f.close()}
})

test('SQL with unbounded execution is terminated and never accepted',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dr-timeout-test-'))
 try{
  await fs.writeFile(path.join(dir,'loop.sql'),'WITH RECURSIVE forever(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM forever) SELECT sum(n) FROM forever;')
  await assert.rejects(inspectDatabases([{name:'loop',profile:'generic',file:path.join(dir,'loop.sql'),target:path.join(dir,'loop.sqlite')}],
   {scope:'component',buckets:[],receiptBindings:[],references:[]},{timeoutMs:300}),
   error=>error.message==='SQLITE_INSPECTION_TIMEOUT'&&error.sqlExecutionStarted===true,
   'deadline starts only after the authorizer was called from native db.exec; child must exit before rejection')
 }finally{await fs.rm(dir,{recursive:true,force:true})}
})

test('configured third-database reference is checked; missing dependency is not called complete',async()=>{
 const f=await fixture()
 try{
  const cfg=structuredClone(f.config)
  cfg.databases.push({name:'document',sourceId:'third-database',profile:'generic',sqlFile:'document.sql'})
  cfg.externalDependencies.push({name:'document',recovery:'included',reason:'Document finance source proof'})
  cfg.references.push({name:'document-owner',from:{database:'document',table:'evidence',columns:['owner_user_id']},to:{database:'homeflow',table:'users',columns:['id']}})
  await fs.writeFile(path.join(f.root,'document.sql'),"CREATE TABLE evidence(owner_user_id TEXT);INSERT INTO evidence VALUES('member');")
  assert.equal((await packBundle(cfg,password,path.join(f.root,'three-db'),{root:f.root})).databases,3)
  await fs.writeFile(path.join(f.root,'document.sql'),"CREATE TABLE evidence(owner_user_id TEXT);INSERT INTO evidence VALUES('foreign-household-user');")
  await assert.rejects(packBundle(cfg,password,path.join(f.root,'bad'),{root:f.root}),/EXTERNAL_REFERENCE_MISMATCH/)
 }finally{await f.close()}
})

test('valid SQLite foreign keys cannot conceal an account or member receipt assigned to the wrong household',async()=>{
 const f=await fixture()
 try{
  const original=await fs.readFile(path.join(f.root,'kakeibo.sql'),'utf8')
  const poisoned=original.split('\n').map(line=>line.startsWith('INSERT INTO "family_financial_accounts"')?
   line.replace("'household-test'","'different-household'"):line).join('\n')
  await fs.writeFile(path.join(f.root,'kakeibo.sql'),poisoned)
  await assert.rejects(packBundle(f.config,password,path.join(f.root,'bad'),{root:f.root}),/FINANCIAL_ACCOUNT_HOUSEHOLD_MISMATCH/)
  await fs.writeFile(path.join(f.root,'kakeibo.sql'),original.replace('request:'+'b'.repeat(32),'request:'+'c'.repeat(32)))
  await assert.rejects(packBundle(f.config,password,path.join(f.root,'bad'),{root:f.root}),/MEMBER_RECEIPT_OWNER_REFERENCE_MISMATCH/)
 }finally{await f.close()}
})

test('an approval for another pending resource fails even when household, requester and payload are identical',async()=>{
 const f=await fixture()
 try{
  f.h.prepare('UPDATE household_approval_requests SET resource_id=? WHERE request_id=?')
   .run('c'.repeat(32),'33333333-3333-4333-8333-333333333333')
  await fs.writeFile(path.join(f.root,'homeflow.sql'),dump(f.h))
  await assert.rejects(packBundle(f.config,password,path.join(f.root,'bad'),{root:f.root}),/CROSS_DATABASE_RESOURCE_MISMATCH/)
 }finally{await f.close()}
})

test('cross-application approvals force dependency disclosure rather than a false complete-system claim',async()=>{
 const f=await fixture()
 try{
  f.h.exec("ALTER TABLE household_approval_requests ADD COLUMN source_app TEXT;UPDATE household_approval_requests SET source_app='jp-document-assistant'")
  await fs.writeFile(path.join(f.root,'homeflow.sql'),dump(f.h))
  await assert.rejects(packBundle(f.config,password,path.join(f.root,'bad'),{root:f.root}),/UNDECLARED_CROSS_APPLICATION_DEPENDENCY/)
  f.config.externalDependencies.push({name:'jp-document-assistant',recovery:'separate-required',reason:'Source document evidence must be recovered separately'})
  assert.equal((await packBundle(f.config,password,path.join(f.root,'disclosed'),{root:f.root})).externalDependencies,1)
 }finally{await f.close()}
})

test('Cloudflare capture adapter uses full exports and reads only, refuses changed data with identical row counts',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dr-capture-test-'))
 try{
  const cfg={format:FORMAT,version:1,scope:'component',accountId:'a'.repeat(32),
   writeFreeze:{confirmed:true,windowId:'isolated-mock-window',startedAt:'2026-12-02T00:00:00.000Z'},
   databases:[{name:'sample',profile:'generic',sourceId:'11111111-1111-4111-8111-111111111111'}],buckets:[],
   requiredSecrets:['TEST_SECRET_NAME'],externalDependencies:[],receiptBindings:[],references:[]}
  const sql="CREATE TABLE sample(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO sample VALUES(1,'first');"
  let exports=0,changing=false
  const fetchImpl=async(url,options={})=>{
   const u=new URL(url),method=options.method||'GET'
   if(u.hostname.endsWith('.r2.cloudflarestorage.com')){
    assert.equal(options.headers?.authorization,undefined,'never leak bearer token to signed download host')
    return new Response(changing&&exports===2?sql.replace('first','other'):sql)
   }
   if(u.pathname.endsWith('/query')){
    assert.equal(method,'POST');assert.match(JSON.parse(options.body).sql,/^SELECT .*sqlite_schema/)
    return Response.json({success:true,result:[{success:true,results:[{type:'table',name:'sample',tbl_name:'sample',sql:'CREATE TABLE sample(id INTEGER PRIMARY KEY,value TEXT)'}]}]})
   }
   assert.ok(u.pathname.endsWith('/export'));assert.equal(method,'POST')
   const body=JSON.parse(options.body);assert.deepEqual(body.dump_options,{no_data:false,no_schema:false,compatibility:'d1'})
   exports++;return Response.json({success:true,result:{status:'complete',at_bookmark:'bookmark-'+exports,
    result:{signed_url:'https://mock.r2.cloudflarestorage.com/sql'}}})
  }
  assert.equal((await captureBundle(cfg,password,path.join(dir,'good'),{token:'fake-read-only-token',fetchImpl,pollMs:0})).databases,1)
  exports=0;changing=true
  await assert.rejects(captureBundle(cfg,password,path.join(dir,'bad'),{token:'fake-read-only-token',fetchImpl,pollMs:0}),/DATABASE_INVENTORY_MISMATCH/)
  assert.equal(await fs.stat(path.join(dir,'bad')).then(()=>true,()=>false),false)
 }finally{await fs.rm(dir,{recursive:true,force:true})}
})

test('Cloudflare R2 listing is complete and stable; oversized total is rejected before object download',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dr-r2-capture-test-'))
 try{
  const cfg={format:FORMAT,version:1,scope:'component',accountId:'a'.repeat(32),
   writeFreeze:{confirmed:true,windowId:'isolated-r2-window',startedAt:'2026-12-02T00:00:00.000Z'},
   databases:[{name:'sample',profile:'generic',sourceId:'11111111-1111-4111-8111-111111111111'}],
   buckets:[{name:'media',sourceName:'sample-media'}],requiredSecrets:['TEST_SECRET_NAME'],externalDependencies:[],receiptBindings:[],references:[]}
  const bytes=Buffer.from('private-image-test'),sql='CREATE TABLE sample(id INTEGER PRIMARY KEY);'
  let lists=0,downloads=0,oversized=false,changing=false
  const metadata={key:'private/key.jpg',etag:'etag-test',last_modified:'2026-12-02T00:00:00Z',size:bytes.length,
   http_metadata:{contentType:'image/jpeg'},custom_metadata:{sha256:sha256(bytes)}}
  const fetchImpl=async(url,options={})=>{
   const u=new URL(url)
   if(u.hostname.endsWith('.r2.cloudflarestorage.com'))return new Response(sql)
   if(u.pathname.endsWith('/query'))return Response.json({success:true,result:[{success:true,results:[
    {type:'table',name:'sample',tbl_name:'sample',sql:'CREATE TABLE sample(id INTEGER PRIMARY KEY)'}]}]})
   if(u.pathname.endsWith('/export'))return Response.json({success:true,result:{status:'complete',at_bookmark:'snapshot',result:{signed_url:'https://mock.r2.cloudflarestorage.com/sql'}}})
   assert.equal(options.method||'GET','GET')
   if(u.pathname.endsWith('/objects')){
    lists++
    return Response.json({success:true,result:oversized?Array.from({length:65},(_,i)=>({...metadata,key:'object-'+i,size:32*1024*1024})):
     [{...metadata,...(changing&&lists>1?{etag:'new-version'}:{})}],result_info:{is_truncated:false}})
   }
   downloads++;return new Response(bytes,{headers:{etag:'"etag-test"','content-type':'image/jpeg'}})
  }
  assert.equal((await captureBundle(cfg,password,path.join(dir,'good'),{token:'fake-read-only-token',fetchImpl})).objects,1)
  assert.equal(downloads,1);assert.equal(lists,2)
  lists=0;changing=true
  await assert.rejects(captureBundle(cfg,password,path.join(dir,'changed'),{token:'fake-read-only-token',fetchImpl}),/R2_BUCKET_CHANGED_DURING_CAPTURE/)
  lists=0;downloads=0;changing=false;oversized=true
  await assert.rejects(captureBundle(cfg,password,path.join(dir,'large'),{token:'fake-read-only-token',fetchImpl}),/BUNDLE_SIZE_LIMIT/)
  assert.equal(downloads,0)
 }finally{await fs.rm(dir,{recursive:true,force:true})}
})
