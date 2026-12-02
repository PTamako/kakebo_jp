import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const app=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8')
const script=app.match(/<script setup>([\s\S]*?)<\/script>/)[1]
const owner={user_id:'owner-a',household_id:'household-a',role:'owner'}
const deferred=()=>{
 let resolve
 const promise=new Promise(done=>{resolve=done})
 return {promise,resolve}
}

// Run the actual setup/controller code with only browser I/O and Vue rendering
// substituted. The tests exercise delayed responses and account transitions;
// they do not assert implementation spelling or inspect production data.
function harness(overrides={}){
 const env={}
 for(const line of script.match(/^import .*$/gm)||[]){
  const names=line.match(/^import\s+\{([^}]+)\}/)?.[1]
  if(names)for(const name of names.split(','))env[name.trim()]=()=>{}
  else{
   const name=line.match(/^import\s+(\w+)/)?.[1]
   if(name)env[name]={}
  }
 }
 const memory=()=>{
  const values=new Map()
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)}
 }
 const revoked=[]
 Object.assign(env,{
  ref:value=>({value}),computed:get=>({get value(){return get()}}),
  watch:()=>{},onMounted:()=>{},onUnmounted:()=>{},provide:()=>{},
  nextTick:async()=>{},readPendingReceiptMarkers:()=>[],
  localStorage:memory(),sessionStorage:memory(),
  document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},
  window:{location:{origin:'https://kakeibo.test'},scrollTo(){}},
  URL:{createObjectURL:()=> 'blob:old-owner-photo',revokeObjectURL:value=>revoked.push(value)},
  fetch:async()=>new Response('{}',{headers:{'content-type':'application/json'}}),
  getReceiptImage:async()=>null,
  ...overrides
 })
 const run=new Function(...Object.keys(env),script.replace(/^import .*$/gm,'')+`
  return {
   onFamilyIdentityChange,api,viewReceipt,closeReceipt,queueDraftSave,syncDraftToD1,onImage,saveAll,
   activate(identity){familyIdentity.value=identity;locked.value=false},
   seedPrivateState(){
    detailSourceEntries.value=[{id:7,merchant:'private merchant',amount:5678}]
    detailFilter.value={period:'year',type:'expense'}
    editingEntry.value={id:7,merchant:'private merchant',amount:5678}
    forms.value=[{merchant:'private draft',amount:1234}];input.value='private source'
    viewedReceiptUrl.value='blob:loaded-owner-photo';viewedReceiptId.value=7
    pendingReceiptUploads.value=[{entryId:7,blob:new Blob(['private image'])}]
   },
   setWriteQueue(value){draftWriteQueue=value},
   prepareSync(localQueue){
    draftHydrated=true;draftRemoteKnown=true;draftLocalQueue=localQueue
    draftCurrentSnapshot={updatedAt:Date.now(),forms:[{amount:1}],input:'private draft'}
    draftCurrentSignature='local-changed';draftRemoteSignature='remote-older'
   },
   familyIdentity,locked,detailSourceEntries,detailFilter,editingEntry,forms,input,
   viewedReceiptUrl,viewedReceiptId,pendingReceiptUploads,receiptImageIds,busy
  }
 `)(...Object.values(env))
 run.activate(owner)
 return {...run,revoked}
}

test('identity loss scrubs loaded detail, editor and receipt memory without deleting saved drafts',()=>{
 let deviceWrites=0
 const h=harness({writeDeviceDraft:async()=>{deviceWrites++}})
 h.seedPrivateState()
 h.onFamilyIdentityChange(null)
 assert.equal(h.locked.value,true)
 assert.deepEqual(h.detailSourceEntries.value,[])
 assert.equal(h.detailFilter.value,null)
 assert.equal(h.editingEntry.value,null)
 assert.deepEqual(h.forms.value,[])
 assert.equal(h.input.value,'')
 assert.equal(h.viewedReceiptUrl.value,'')
 assert.equal(h.viewedReceiptId.value,null)
 assert.deepEqual(h.pendingReceiptUploads.value,[])
 assert.ok(h.revoked.includes('blob:loaded-owner-photo'))
 assert.equal(deviceWrites,0,'privacy cleanup must preserve saved device recovery data')
})

test('a successful API response from a previous owner session cannot repopulate the next session',async()=>{
 const response=deferred(),h=harness({fetch:()=>response.promise})
 const pending=h.api('entries?year=2026')
 h.onFamilyIdentityChange(null)
 h.activate({...owner,user_id:'owner-b'})
 response.resolve(new Response('[{"merchant":"private merchant","amount":5678}]'))
 await assert.rejects(pending,/アカウント|認証/)
})

test('a late 401 from an old request cannot log out a newly authenticated owner',async()=>{
 const response=deferred(),h=harness({fetch:()=>response.promise})
 const pending=h.api('stats?year=2026')
 h.onFamilyIdentityChange(null)
 h.activate({...owner,user_id:'owner-b'})
 response.resolve(new Response('{"code":"HOMEFLOW_OWNER_REQUIRED"}',{status:401}))
 await assert.rejects(pending)
 assert.equal(h.familyIdentity.value?.user_id,'owner-b')
 assert.equal(h.locked.value,false)
})

test('identity is checked after JSON parsing, not only after response headers arrive',async()=>{
 const body=deferred(),h=harness({fetch:async()=>({status:200,ok:true,json:()=>body.promise})})
 const pending=h.api('entries?month=2026-12')
 await Promise.resolve()
 h.onFamilyIdentityChange(null)
 h.activate(owner)
 body.resolve([{amount:5678}])
 await assert.rejects(pending,/アカウント|認証/)
})

test('a receipt download cannot recreate a private object URL after identity loss',async()=>{
 const image=deferred(),h=harness({getR2Receipt:()=>image.promise})
 const pending=h.viewReceipt(7)
 h.onFamilyIdentityChange(null)
 image.resolve(new Blob(['private image'],{type:'image/jpeg'}))
 await pending
 assert.equal(h.viewedReceiptUrl.value,'')
 assert.equal(h.viewedReceiptId.value,null)
})

test('closing a receipt while it loads prevents the late response reopening it',async()=>{
 const image=deferred(),h=harness({getR2Receipt:()=>image.promise})
 const pending=h.viewReceipt(7)
 h.closeReceipt()
 image.resolve(new Blob(['private image'],{type:'image/jpeg'}))
 await pending
 assert.equal(h.viewedReceiptUrl.value,'')
})

test('queued draft backup cannot start under the next signed-in cookie',async()=>{
 const priorWrite=deferred()
 let calls=0
 const h=harness({fetch:async()=>{calls++;return new Response('{}')}})
 h.setWriteQueue(priorWrite.promise)
 const pending=h.queueDraftSave({updatedAt:Date.now(),forms:[{amount:1}],input:'private draft'})
 h.onFamilyIdentityChange(null)
 h.activate({...owner,user_id:'owner-b'})
 priorWrite.resolve()
 await assert.rejects(pending,/アカウント|認証/)
 assert.equal(calls,0)
})

test('draft synchronization waiting for local durability cannot switch to the next account',async()=>{
 const local=deferred()
 let calls=0
 const h=harness({fetch:async()=>{calls++;return new Response('{}')}})
 h.prepareSync(local.promise)
 const pending=h.syncDraftToD1()
 h.onFamilyIdentityChange(null)
 h.activate({...owner,user_id:'owner-b'})
 local.resolve()
 await pending
 assert.equal(calls,0)
})

test('on-device OCR finishing after identity loss cannot repopulate the private draft',async()=>{
 const result=deferred(),h=harness({ocrImage:()=>result.promise})
 const pending=h.onImage({target:{files:[new Blob(['private photo'])],value:'selected'}})
 h.onFamilyIdentityChange(null)
 result.resolve('private receipt text')
 await pending
 assert.equal(h.input.value,'')
 assert.deepEqual(h.forms.value,[])
})

test('an old save waiting for device durability cannot submit or erase drafts after the same owner signs in again',async()=>{
 const entered=deferred(),local=deferred(),posted=[]
 const h=harness({
  persistFinancialDraftBeforePost:async({snapshot})=>{
   entered.resolve();await local.promise;return snapshot
  },
  fetch:async(path,options)=>{
   if(path==='/api/entries'&&options.method==='POST'){
    posted.push(JSON.parse(options.body));return new Response('{"id":77}')
   }
   return new Response(path.startsWith('/api/stats')?'{}':'[]')
  }
 })
 h.forms.value=[{date:'2026-12-02',amount:1234,type:'expense',merchant:'old draft'}]
 const saving=h.saveAll()
 await entered.promise
 h.onFamilyIdentityChange(null)
 h.activate(owner)
 const newDraft={date:'2026-12-02',amount:999,type:'expense',merchant:'new draft'}
 h.forms.value=[newDraft];h.input.value='new input';h.busy.value='new session operation'
 local.resolve()
 await saving
 assert.deepEqual(posted,[])
 assert.deepEqual(h.forms.value,[newDraft])
 assert.equal(h.input.value,'new input')
 assert.equal(h.busy.value,'new session operation','an old finally must not clear new-session work')
})

test('an old duplicate lookup cannot clear a new login operation when its response is rejected',async()=>{
 const response=deferred()
 const h=harness({fetch:()=>response.promise})
 h.forms.value=[{date:'2026-12-02',amount:1234,type:'expense',merchant:'old draft'}]
 const saving=h.saveAll()
 h.onFamilyIdentityChange(null)
 h.activate(owner)
 h.busy.value='new session operation'
 response.resolve(new Response('[]'))
 await saving
 assert.equal(h.busy.value,'new session operation')
})

test('an old saved entry receipt response cannot clear new drafts or repopulate private image state',async()=>{
 const entered=deferred(),upload=deferred()
 let deviceImageDeletes=0
 const h=harness({
  persistFinancialDraftBeforePost:async({snapshot})=>snapshot,
  uploadR2Receipt:async()=>{entered.resolve();await upload.promise},
  deleteReceiptImage:async()=>{deviceImageDeletes++},
  fetch:async(path,options)=>new Response(path==='/api/entries'&&options.method==='POST'
   ?'{"id":77}':path.startsWith('/api/stats')?'{}':'[]')
 })
 h.forms.value=[{date:'2026-12-02',amount:1234,type:'expense',merchant:'old draft',
  receiptImage:new Blob(['old receipt'])}]
 const saving=h.saveAll()
 await entered.promise
 h.onFamilyIdentityChange(null)
 h.activate(owner)
 const newDraft={date:'2026-12-02',amount:999,type:'expense',merchant:'new draft'}
 h.forms.value=[newDraft];h.input.value='new input';h.busy.value='new session operation'
 upload.resolve()
 await saving
 assert.deepEqual(h.forms.value,[newDraft])
 assert.equal(h.input.value,'new input')
 assert.equal(h.busy.value,'new session operation')
 assert.deepEqual([...h.receiptImageIds.value],[])
 assert.deepEqual(h.pendingReceiptUploads.value,[])
 assert.equal(deviceImageDeletes,0,'a stale receipt completion must not touch current device images')
})
