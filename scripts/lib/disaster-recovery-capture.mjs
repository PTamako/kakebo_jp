// All remote operations are reads/export jobs. No D1 import/query mutation,
// R2 PUT/DELETE, resource creation, application configuration or restore API.
import {promises as fs} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {packBundle,validateConfig,inspectDatabases,sha256,fail} from './disaster-recovery.mjs'

const API='https://api.cloudflare.com/client/v4'
const MAX_SQL=128*1024*1024,MAX_OBJECT=32*1024*1024,MAX_TOTAL=2*1024*1024*1024
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const canonical=x=>JSON.stringify(Array.isArray(x)?x.map(v=>JSON.parse(canonical(v))):
 x&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,JSON.parse(canonical(v))])):x)
async function bounded(response,max){
 if(!response.ok)fail('CLOUDFLARE_READ_FAILED')
 if(Number(response.headers.get('content-length')||0)>max)fail('REMOTE_RESPONSE_SIZE_LIMIT')
 const chunks=[];let length=0
 for await(const chunk of response.body){length+=chunk.length;if(length>max){await response.body.cancel?.().catch(()=>{});fail('REMOTE_RESPONSE_SIZE_LIMIT')}chunks.push(Buffer.from(chunk))}
 return Buffer.concat(chunks)
}

export async function captureBundle(config,password,out,{token=process.env.CLOUDFLARE_API_TOKEN,
 fetchImpl=globalThis.fetch,pollMs=1000}={}){
 validateConfig(config)
 if(typeof password!=='string'||password.length<16||password.length>1024)fail('PASSWORD_REQUIRES_16_TO_1024_CHARACTERS')
 if(await fs.lstat(out).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e)))fail('OUTPUT_ALREADY_EXISTS')
 if(!/^[a-f0-9]{32}$/i.test(config.accountId||'')||typeof token!=='string'||token.length<10)fail('CLOUDFLARE_READ_CREDENTIAL_REQUIRED')
 for(const d of config.databases)if(!/^[a-f0-9-]{36}$/i.test(d.sourceId))fail('INVALID_D1_ID')
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'kakeibo-dr-capture-'));await fs.chmod(temp,0o700)
 const write=async(name,bytes)=>fs.writeFile(path.join(temp,name),bytes,{flag:'wx',mode:0o600})
 const request=async(suffix,options={})=>fetchImpl(API+'/accounts/'+config.accountId+suffix,{
  ...options,redirect:'error',signal:AbortSignal.timeout(60000),headers:{authorization:'Bearer '+token,
   ...(options.body?{'content-type':'application/json'}:{}),...options.headers}})
 const api=async(suffix,options={})=>{
  let x;try{x=JSON.parse(await bounded(await request(suffix,options),32*1024*1024))}catch(e){if(/^[A-Z_]+$/.test(e.message))throw e;fail('INVALID_CLOUDFLARE_RESPONSE')}
  if(x?.success!==true)fail('CLOUDFLARE_READ_FAILED')
  return x
 }
 const schema=async d=>{
  const x=await api('/d1/database/'+d.sourceId+'/query',{method:'POST',body:JSON.stringify({
   sql:"SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name != '_cf_KV' AND tbl_name != '_cf_KV' ORDER BY type,name"})})
  if(x.result?.length!==1||x.result[0].success===false||!Array.isArray(x.result[0].results))fail('SOURCE_SCHEMA_READ_FAILED')
  if(x.result[0].results.some(r=>/^CREATE\s+VIRTUAL\s+TABLE/i.test(r.sql||'')))fail('UNSUPPORTED_VIRTUAL_TABLE')
  return x.result[0].results
 }
 const exportD1=async d=>{
  let payload={output_format:'polling',dump_options:{no_data:false,no_schema:false,compatibility:'d1'}},bookmark=''
  for(let i=0;i<600;i++){
   const {result:r}=await api('/d1/database/'+d.sourceId+'/export',{method:'POST',body:JSON.stringify(payload)})
   if(r?.status==='error')fail('D1_EXPORT_FAILED')
   if(r?.status==='complete'){
    const u=new URL(r.result?.signed_url||'')
    // Never forward the API bearer token to the signed download URL.
    if(u.protocol!=='https:'||u.username||u.password||!u.hostname.endsWith('.r2.cloudflarestorage.com'))fail('UNEXPECTED_D1_EXPORT_DOWNLOAD_HOST')
    const bytes=await bounded(await fetchImpl(u,{redirect:'error',signal:AbortSignal.timeout(60000)}),MAX_SQL)
    return {bytes,bookmark:r.at_bookmark||bookmark}
   }
   if(r?.status!=='active'||typeof r.at_bookmark!=='string'||!r.at_bookmark)fail('INVALID_D1_EXPORT_STATUS')
   bookmark=r.at_bookmark;payload={output_format:'polling',current_bookmark:bookmark}
   await pause(pollMs)
  }
  fail('D1_EXPORT_TIMEOUT')
 }
 const list=async bucket=>{
  const objects=[],seen=new Set();let cursor=''
  for(let page=0;page<10001;page++){
   const query=new URLSearchParams({per_page:'1000',...(cursor?{cursor}:{})})
   const x=await api('/r2/buckets/'+encodeURIComponent(bucket.sourceName)+'/objects?'+query)
   if(!Array.isArray(x.result)||x.result_info?.delimited?.length)fail('INVALID_R2_LISTING')
   for(const o of x.result){
    if(typeof o.key!=='string'||seen.has(o.key)||!Number.isSafeInteger(o.size)||o.size<0||o.size>MAX_OBJECT||o.ssec)fail('UNSUPPORTED_R2_OBJECT')
    if(!o.etag||!o.last_modified)fail('R2_VERSION_METADATA_REQUIRED')
    seen.add(o.key);objects.push(o)
   }
   if(objects.length>100000)fail('R2_OBJECT_COUNT_LIMIT')
   if(x.result_info?.is_truncated===false)return objects.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
   if(x.result_info?.is_truncated!==true||typeof x.result_info.cursor!=='string'||!x.result_info.cursor||x.result_info.cursor===cursor)fail('R2_PAGINATION_INCOMPLETE')
   cursor=x.result_info.cursor
  }
  fail('R2_PAGINATION_LIMIT')
 }
 try{
  const beforeSchemas=[],bookmarks=[]
  let captureBytes=0,capturedObjectCount=0
  const local={...config,databases:config.databases.map(x=>({...x})),buckets:config.buckets.map(x=>({...x,objects:[],inventoryComplete:true}))}
  for(let i=0;i<local.databases.length;i++){
   const d=local.databases[i];beforeSchemas.push(await schema(d))
   const first=await exportD1(d);captureBytes+=first.bytes.length
   if(captureBytes>MAX_TOTAL)fail('BUNDLE_SIZE_LIMIT')
   d.sqlFile='database-'+i+'.sql';await write(d.sqlFile,first.bytes)
   bookmarks.push({database:d.name,first:first.bookmark})
  }
  const beforeBuckets=[]
  for(let i=0;i<local.buckets.length;i++){
   const b=local.buckets[i],listing=await list(b);beforeBuckets.push(listing)
   capturedObjectCount+=listing.length;if(capturedObjectCount>100000)fail('R2_OBJECT_COUNT_LIMIT')
   if(listing.reduce((total,o)=>total+o.size,captureBytes)>MAX_TOTAL)fail('BUNDLE_SIZE_LIMIT')
   for(let j=0;j<listing.length;j++){
    const o=listing[j]
    // URL parsers collapse literal dot segments. Refuse an ambiguous remote key,
    // while offline pack/restore can preserve it safely as metadata.
    if(o.key.split('/').some(p=>p==='.'||p==='..'))fail('UNSUPPORTED_REMOTE_OBJECT_KEY')
    const key=o.key.split('/').map(encodeURIComponent).join('/')
    const response=await request('/r2/buckets/'+encodeURIComponent(b.sourceName)+'/objects/'+key)
    if(response.headers.get('etag')!=='"'+o.etag+'"')fail('R2_OBJECT_CHANGED_DURING_CAPTURE')
    // Fetch transparently decodes content-encoding; do not silently back up
    // different bytes. Current receipt/media objects are unencoded images.
    if(o.http_metadata?.contentEncoding||response.headers.get('content-encoding'))fail('ENCODED_R2_OBJECT_REQUIRES_RAW_EXPORT')
    const bytes=await bounded(response,MAX_OBJECT)
    if(bytes.length!==o.size)fail('R2_OBJECT_CHANGED_DURING_CAPTURE')
    captureBytes+=bytes.length;if(captureBytes>MAX_TOTAL)fail('BUNDLE_SIZE_LIMIT')
    const file='object-'+i+'-'+j+'.bin';await write(file,bytes)
    b.objects.push({key:o.key,file,size:o.size,sha256:sha256(bytes),etag:o.etag,lastModified:o.last_modified,
     httpMetadata:o.http_metadata||{},customMetadata:o.custom_metadata||{},storageClass:o.storage_class||'Standard'})
   }
  }
  // Compare TWO complete logical database snapshots, not just row counts or a
  // schema version. This detects writes during capture even when totals match.
  const neutral={scope:'component',buckets:[],references:[],receiptBindings:[]}
  const first=await inspectDatabases(local.databases.map((d,i)=>({name:d.name,profile:'generic',
   file:path.join(temp,d.sqlFile),target:path.join(temp,'first-'+i+'.sqlite')})),neutral)
  for(let i=0;i<local.databases.length;i++){
   const d=local.databases[i],expected=first.databases[i].inventory
   if(canonical(expected.schema)!==canonical(beforeSchemas[i]))fail('D1_EXPORT_SCHEMA_OMISSION')
   const final=await exportD1(d);await write('final-'+i+'.sql',final.bytes)
   bookmarks[i].last=final.bookmark
   await inspectDatabases([{name:d.name,profile:'generic',file:path.join(temp,'final-'+i+'.sql'),
    target:path.join(temp,'final-'+i+'.sqlite'),expected}],neutral)
   if(canonical(await schema(d))!==canonical(beforeSchemas[i]))fail('DATABASE_CHANGED_DURING_CAPTURE')
  }
  for(let i=0;i<local.buckets.length;i++)if(canonical(await list(local.buckets[i]))!==canonical(beforeBuckets[i]))fail('R2_BUCKET_CHANGED_DURING_CAPTURE')
  local.capture={method:'cloudflare-full-export-and-r2-double-inventory',startedAt:config.writeFreeze.startedAt,
   completedAt:new Date().toISOString(),databaseBookmarks:bookmarks,
   limitation:'Requires coordinated application and scheduled-job write freeze; D1 and R2 have no common transaction.'}
  return await packBundle(local,password,out,{root:temp})
 }finally{await fs.rm(temp,{recursive:true,force:true})}
}
