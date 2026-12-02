// Administrative, offline disaster recovery. Never imported by the browser/Worker.
import {promises as fs, constants as F} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash,randomBytes,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto'
import {fork} from 'node:child_process'

export const FORMAT='kakeibo-household-disaster-recovery'
export const VERSION=1
const MAX_SQL=128*1024*1024,MAX_OBJECT=32*1024*1024,MAX_MANIFEST=32*1024*1024
const MAX_TOTAL=2*1024*1024*1024,MAX_OBJECTS=100000
export const sha256=x=>createHash('sha256').update(x).digest('hex')
export const fail=code=>{throw Error(code)}
const slug=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(x)
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const object=x=>x&&typeof x==='object'&&!Array.isArray(x)
const exists=async p=>fs.lstat(p).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e))
export async function readPrivateFile(file,max){
 const handle=await fs.open(file,F.O_RDONLY|F.O_NOFOLLOW)
 try{
  const stat=await handle.stat()
  if(!stat.isFile()||stat.size>max)fail('INPUT_FILE_INVALID_OR_TOO_LARGE')
  const bytes=await handle.readFile()
  if(bytes.length!==stat.size)fail('INPUT_FILE_CHANGED')
  return bytes
 }finally{await handle.close()}
}
async function sourceFile(root,name,max){
 if(typeof name!=='string'||path.isAbsolute(name)||name.split(/[\\/]/).some(x=>x==='..'||x===''))fail('UNSAFE_SOURCE_PATH')
 const actual=await fs.realpath(path.join(root,name)),base=await fs.realpath(root)
 if(!actual.startsWith(base+path.sep))fail('UNSAFE_SOURCE_PATH')
 // No symlinks, including directory components, may redirect an imported inventory.
 let current=base
 for(const part of name.split('/')){current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink())fail('UNSAFE_SOURCE_PATH')}
 return readPrivateFile(actual,max)
}
async function write(file,data){
 const handle=await fs.open(file,'wx',0o600)
 try{await handle.writeFile(data);await handle.sync()}finally{await handle.close()}
}
async function staging(out){
 const absolute=path.resolve(out)
 if(await exists(absolute))fail('OUTPUT_ALREADY_EXISTS')
 const parent=await fs.realpath(path.dirname(absolute))
 const stage=await fs.mkdtemp(path.join(parent,'.kakeibo-dr-incomplete-'))
 await fs.chmod(stage,0o700)
 return {stage,out:path.join(parent,path.basename(absolute))}
}
async function publish(stage,out){
 if(await exists(out))fail('OUTPUT_ALREADY_EXISTS')
 await fs.rename(stage,out)
}
function keyFor(password,salt){
 if(typeof password!=='string'||password.length<16||password.length>1024)fail('PASSWORD_REQUIRES_16_TO_1024_CHARACTERS')
 return scryptSync(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024})
}
const aad=(header,name)=>Buffer.from(JSON.stringify(header)+'\n'+name)
function seal(bytes,key,header,name){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
 cipher.setAAD(aad(header,name))
 const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),encrypted])
}
function unseal(bytes,key,header,name){
 try{
  if(bytes.length<28)fail('INVALID_ENCRYPTED_BLOB')
  const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
  cipher.setAAD(aad(header,name));cipher.setAuthTag(bytes.subarray(12,28))
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()])
 }catch{fail('PASSWORD_OR_BUNDLE_AUTHENTICATION_FAILED')}
}
function metadata(map){
 return object(map)&&Object.keys(map).length<=64&&Object.entries(map).every(([k,v])=>
  typeof k==='string'&&k.length<=256&&typeof v==='string'&&v.length<=4096)
}
export function validateConfig(config){
 if(!object(config)||config.format!==FORMAT||config.version!==VERSION||
  !['household-finance','component'].includes(config.scope))fail('INVALID_BACKUP_CONFIG')
 if(!object(config.writeFreeze)||config.writeFreeze.confirmed!==true||
  typeof config.writeFreeze.windowId!=='string'||config.writeFreeze.windowId.length<8||
  !Number.isFinite(Date.parse(config.writeFreeze.startedAt)))fail('COORDINATED_WRITE_FREEZE_REQUIRED')
 if(!Array.isArray(config.databases)||config.databases.length<1||config.databases.length>16||
  !Array.isArray(config.buckets)||config.buckets.length>16)fail('INVALID_RESOURCE_INVENTORY')
 if(config.buckets.reduce((count,b)=>count+(Array.isArray(b.objects)?b.objects.length:0),0)>MAX_OBJECTS)fail('R2_OBJECT_COUNT_LIMIT')
 const names=new Set(),ids=new Set()
 for(const d of config.databases){
  if(!slug(d.name)||names.has(d.name)||typeof d.sourceId!=='string'||d.sourceId.length<1||ids.has(d.sourceId)||
   !['kakeibo','homeflow','generic'].includes(d.profile))fail('INVALID_DATABASE_INVENTORY')
  names.add(d.name);ids.add(d.sourceId)
 }
 if(config.databases.filter(x=>x.profile==='kakeibo').length>1||config.databases.filter(x=>x.profile==='homeflow').length>1)fail('AMBIGUOUS_DATABASE_PROFILE')
 if(config.scope==='household-finance'&&(!config.databases.some(x=>x.profile==='kakeibo')||!config.databases.some(x=>x.profile==='homeflow')))fail('KAKEIBO_AND_HOMEFLOW_REQUIRED')
 const buckets=new Set()
 for(const b of config.buckets){if(!slug(b.name)||buckets.has(b.name)||typeof b.sourceName!=='string'||!slug(b.sourceName))fail('INVALID_BUCKET_INVENTORY');buckets.add(b.name)}
 if(!Array.isArray(config.requiredSecrets)||!config.requiredSecrets.length||
  config.requiredSecrets.some(x=>typeof x!=='string'||!/^[A-Z][A-Z0-9_]{1,100}$/.test(x)))fail('SECRET_REQUIREMENT_NAMES_ONLY')
 if(!Array.isArray(config.externalDependencies)||config.externalDependencies.some(x=>!object(x)||
  !slug(x.name)||!['included','separate-required'].includes(x.recovery)||typeof x.reason!=='string'||x.reason.length>400))fail('EXTERNAL_DEPENDENCIES_REQUIRED')
 for(const dependency of config.externalDependencies)if(dependency.recovery==='included'&&!names.has(dependency.name))fail('DECLARED_DATABASE_DEPENDENCY_MISSING')
 for(const binding of config.receiptBindings||[])if(!names.has(binding.database)||!buckets.has(binding.bucket))fail('RECEIPT_BINDING_MISSING')
 return config
}
function manifestConfig(config){
 return {format:FORMAT,version:VERSION,scope:config.scope,writeFreeze:config.writeFreeze,
  databases:config.databases.map(({name,sourceId,profile})=>({name,sourceId,profile})),
  buckets:config.buckets.map(({name,sourceName})=>({name,sourceName})),
  requiredSecrets:config.requiredSecrets,externalDependencies:config.externalDependencies,
  references:config.references||[],receiptBindings:config.receiptBindings||[]}
}
export function inspectDatabases(databases,config,{timeoutMs=60000}={}){
 return new Promise((resolve,reject)=>{
  // worker.terminate() does not interrupt native sqlite3_step reliably. A
  // separate process can be killed even while malicious SQL stays in C code.
  // No API token, password, inherited NODE_OPTIONS or shell is given to it.
  const child=fork(new URL('./disaster-recovery-sqlite.mjs',import.meta.url),[],{
   execArgv:['--max-old-space-size=512'],env:{TZ:'UTC'},stdio:['ignore','ignore','ignore','ipc']})
  let result,error,executing=false
  const kill=()=>{error=Object.assign(Error('SQLITE_INSPECTION_TIMEOUT'),{sqlExecutionStarted:executing});child.kill('SIGKILL')}
  let timer=setTimeout(kill,60000)
  child.on('message',r=>{
   if(r?.phase==='sqlite-start'&&!executing){executing=true;clearTimeout(timer);timer=setTimeout(kill,timeoutMs);return}
   if(r?.ok===true)result=r
   else if(r?.ok===false)error=Error(/^[A-Z][A-Z0-9_]{3,80}$/.test(r.code||'')?r.code:'SQLITE_PROCESS_FAILED')
  })
  child.on('error',()=>{error=Error('SQLITE_PROCESS_FAILED')})
  child.on('close',code=>{
   clearTimeout(timer)
   if(error)reject(error)
   else if(code===0&&result)resolve(result)
   else reject(Error('SQLITE_PROCESS_FAILED'))
  })
  child.send({databases,config})
 })
}

export async function packBundle(config,password,out,{root=process.cwd(),timeoutMs}={}){
 validateConfig(config)
 // Validate/derive before creating temporary plaintext directories.
 const header={format:FORMAT,version:VERSION,cipher:'aes-256-gcm',
  kdf:'scrypt-N32768-r8-p1',salt:randomBytes(32).toString('hex'),id:randomBytes(16).toString('hex')}
 const key=keyFor(password,header.salt)
 const {stage,out:target}=await staging(out)
 const plain=await fs.mkdtemp(path.join(os.tmpdir(),'kakeibo-dr-check-'))
 await fs.chmod(plain,0o700)
 let total=0,ordinal=0
 const files=[]
 try{
  const manifest={...manifestConfig(config),createdAt:new Date().toISOString(),capture:config.capture||{method:'operator-supplied-exports'},files}
  const add=async bytes=>{
   total+=bytes.length;if(total>MAX_TOTAL)fail('BUNDLE_SIZE_LIMIT')
   const blob='data-'+String(++ordinal).padStart(6,'0')+'.enc'
   const descriptor={blob,size:bytes.length,sha256:sha256(bytes)}
   files.push(descriptor);await write(path.join(stage,blob),seal(bytes,key,header,blob));return descriptor
  }
  const databases=[]
  for(let i=0;i<config.databases.length;i++){
   const d=config.databases[i],bytes=await sourceFile(root,d.sqlFile,MAX_SQL)
   if(!bytes.length)fail('EMPTY_SQL_EXPORT')
   const file=path.join(plain,'database-'+i+'.sql');await write(file,bytes)
   manifest.databases[i].sql=await add(bytes)
   databases.push({...d,file,target:path.join(plain,'database-'+i+'.sqlite')})
  }
  for(let i=0;i<config.buckets.length;i++){
   const b=config.buckets[i]
   if(b.inventoryComplete!==true||!Array.isArray(b.objects)||b.objects.length>MAX_OBJECTS)fail('COMPLETE_R2_INVENTORY_REQUIRED')
   const objects=[],seen=new Set()
   for(const o of b.objects){
    if(typeof o.key!=='string'||Buffer.byteLength(o.key)>1024||!o.key||seen.has(o.key)||
     !Number.isSafeInteger(o.size)||o.size<0||o.size>MAX_OBJECT||!hex(o.sha256)||
     !metadata(o.httpMetadata||{})||!metadata(o.customMetadata||{}))fail('INVALID_R2_OBJECT_INVENTORY')
    seen.add(o.key)
    const bytes=await sourceFile(root,o.file,MAX_OBJECT)
    if(bytes.length!==o.size||sha256(bytes)!==o.sha256)fail('R2_OBJECT_DIGEST_MISMATCH')
    objects.push({key:o.key,size:o.size,sha256:o.sha256,etag:o.etag||null,lastModified:o.lastModified||null,
     httpMetadata:o.httpMetadata||{},customMetadata:o.customMetadata||{},storageClass:o.storageClass||'Standard',data:await add(bytes)})
   }
   manifest.buckets[i].inventoryComplete=true
   manifest.buckets[i].objects=objects.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
  }
  const checked=await inspectDatabases(databases,manifest,{timeoutMs})
  for(const d of manifest.databases)d.inventory=checked.databases.find(x=>x.name===d.name).inventory
  manifest.verification={relations:checked.relations,receipts:checked.receipts,
   totalBytes:total,networkRestoreImplemented:false,
   completeness:config.externalDependencies.some(x=>x.recovery==='separate-required')?'configured-resources-with-external-dependencies':'configured-resources',
   sourceConsistency:'operator-write-freeze-required-no-cross-resource-transaction'}
  const encoded=Buffer.from(JSON.stringify(manifest))
  if(encoded.length>MAX_MANIFEST)fail('MANIFEST_SIZE_LIMIT')
  await write(path.join(stage,'manifest.enc'),seal(encoded,key,header,'manifest.enc'))
  await write(path.join(stage,'header.json'),JSON.stringify(header,null,2)+'\n')
  // A final complete read/decrypt/rebuild is required before publishing the package.
  const verified=await verifyBundle(stage,password,{timeoutMs})
  await publish(stage,target)
  return verified
 }finally{
  key.fill(0)
  await fs.rm(plain,{recursive:true,force:true})
  await fs.rm(stage,{recursive:true,force:true})
 }
}

async function loadBundle(bundle,password,working,{timeoutMs}={}){
 const root=await fs.realpath(bundle)
 if((await fs.lstat(bundle)).isSymbolicLink())fail('BUNDLE_SYMLINK_FORBIDDEN')
 let header
 try{header=JSON.parse(await readPrivateFile(path.join(root,'header.json'),4096))}catch{fail('INVALID_BUNDLE_HEADER')}
 if(!object(header)||Object.keys(header).sort().join(',')!=='cipher,format,id,kdf,salt,version'||
  header.format!==FORMAT||header.version!==VERSION||header.cipher!=='aes-256-gcm'||
  header.kdf!=='scrypt-N32768-r8-p1'||!hex(header.salt)||!/^[a-f0-9]{32}$/.test(header.id))fail('UNSUPPORTED_BUNDLE_FORMAT')
 const key=keyFor(password,header.salt)
 try{
  let manifest
  try{manifest=JSON.parse(unseal(await readPrivateFile(path.join(root,'manifest.enc'),MAX_MANIFEST+28),key,header,'manifest.enc'))}
  catch(e){if(e.message==='PASSWORD_OR_BUNDLE_AUTHENTICATION_FAILED')throw e;fail('INVALID_BUNDLE_MANIFEST')}
  validateConfig(manifest)
  if(!Array.isArray(manifest.files)||manifest.files.length>MAX_OBJECTS+16)fail('INVALID_BLOB_INVENTORY')
  const seen=new Set(),descriptors=new Map(),plainFiles=new Map();let total=0
  for(const file of manifest.files){
   if(!object(file)||!/^data-[0-9]{6}\.enc$/.test(file.blob)||seen.has(file.blob)||
    !hex(file.sha256)||!Number.isSafeInteger(file.size)||file.size<0||file.size>MAX_SQL)fail('INVALID_BLOB_INVENTORY')
   seen.add(file.blob);total+=file.size;if(total>MAX_TOTAL)fail('BUNDLE_SIZE_LIMIT')
   const bytes=unseal(await readPrivateFile(path.join(root,file.blob),file.size+28),key,header,file.blob)
   if(bytes.length!==file.size||sha256(bytes)!==file.sha256)fail('BLOB_DIGEST_MISMATCH')
   const output=path.join(working,file.blob+'.plain');await write(output,bytes)
   descriptors.set(file.blob,file);plainFiles.set(file.blob,output)
  }
  const actual=[]
  for await(const entry of await fs.opendir(root)){
   actual.push(entry.name);if(actual.length>seen.size+2)fail('UNEXPECTED_OR_MISSING_BUNDLE_FILE')
  }
  actual.sort();const expected=['header.json','manifest.enc',...seen].sort()
  if(JSON.stringify(actual)!==JSON.stringify(expected))fail('UNEXPECTED_OR_MISSING_BUNDLE_FILE')
  const references=new Set()
  const use=(descriptor,max)=>{
   if(!object(descriptor)||JSON.stringify(descriptors.get(descriptor.blob))!==JSON.stringify(descriptor)||descriptor.size>max||references.has(descriptor.blob))fail('INVALID_BLOB_REFERENCE')
   references.add(descriptor.blob);return plainFiles.get(descriptor.blob)
  }
  const databases=[]
  for(const d of manifest.databases){
   if(!d.inventory)fail('DATABASE_INVENTORY_MISSING')
   databases.push({...d,file:use(d.sql,MAX_SQL),target:path.join(working,d.name+'.sqlite'),expected:d.inventory})
  }
  for(const b of manifest.buckets){
   if(b.inventoryComplete!==true||!Array.isArray(b.objects)||b.objects.length>MAX_OBJECTS)fail('INVALID_R2_INVENTORY')
   const keys=new Set()
   for(const o of b.objects){
    if(typeof o.key!=='string'||!o.key||Buffer.byteLength(o.key)>1024||keys.has(o.key)||
     o.size!==o.data?.size||o.sha256!==o.data?.sha256||!metadata(o.httpMetadata)||!metadata(o.customMetadata))fail('INVALID_R2_INVENTORY')
    keys.add(o.key);use(o.data,MAX_OBJECT)
   }
  }
  if(references.size!==seen.size)fail('UNREFERENCED_BUNDLE_DATA')
  const checked=await inspectDatabases(databases,manifest,{timeoutMs})
  if(JSON.stringify(checked.relations)!==JSON.stringify(manifest.verification?.relations)||
   JSON.stringify(checked.receipts)!==JSON.stringify(manifest.verification?.receipts)||
   total!==manifest.verification?.totalBytes)fail('VERIFICATION_REPORT_MISMATCH')
  return {manifest,databases,plainFiles,manifestSha256:sha256(JSON.stringify(manifest))}
 }finally{key.fill(0)}
}
const summary=m=>({ok:true,format:FORMAT,version:VERSION,scope:m.scope,
 databases:m.databases.length,tables:m.databases.reduce((n,d)=>n+d.inventory.tables.length,0),
 buckets:m.buckets.length,objects:m.buckets.reduce((n,b)=>n+b.objects.length,0),
 totalBytes:m.verification.totalBytes,externalDependencies:m.externalDependencies.filter(x=>x.recovery==='separate-required').length,
 productionCutoverAuthorized:false})

export async function verifyBundle(bundle,password,options={}){
 const work=await fs.mkdtemp(path.join(os.tmpdir(),'kakeibo-dr-verify-'));await fs.chmod(work,0o700)
 try{return summary((await loadBundle(bundle,password,work,options)).manifest)}
 finally{await fs.rm(work,{recursive:true,force:true})}
}
export async function restoreLocal(bundle,password,out,options={}){
 const {stage,out:target}=await staging(out)
 try{
  const {manifest,databases,plainFiles,manifestSha256}=await loadBundle(bundle,password,stage,options)
  const objects=[]
  for(const d of databases)await fs.rename(d.file,path.join(stage,d.name+'.sql'))
  await fs.mkdir(path.join(stage,'objects'),{mode:0o700})
  for(const b of manifest.buckets)for(const o of b.objects){
   // Object keys are DATA, never paths. Even '../' and absolute R2 keys stay safe.
   const file='objects/'+o.data.blob+'.object'
   await fs.rename(plainFiles.get(o.data.blob),path.join(stage,file))
   objects.push({bucket:b.name,...o,file})
  }
  await write(path.join(stage,'r2-objects.json'),JSON.stringify(objects,null,2)+'\n')
  await write(path.join(stage,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
  await write(path.join(stage,'LOCAL_VERIFIED.json'),JSON.stringify({
   ...summary(manifest),manifestSha256,verifiedAt:new Date().toISOString(),
   state:'LOCAL_ISOLATED_RESTORE_VERIFIED',networkRestoreImplemented:false,
   warning:'Private plaintext recovery material. Not a deployment or production cutover approval.'},null,2)+'\n')
  await publish(stage,target)
  return summary(manifest)
 }finally{await fs.rm(stage,{recursive:true,force:true})}
}
