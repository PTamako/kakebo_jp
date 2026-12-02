import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const member=source('src/FamilyMemberWorkspace.vue')
const approval=source('src/FamilySharedMutationRequests.vue')
const contextBody=member.slice(member.indexOf('function memberDraftContext(){'),
 member.indexOf('function memberDraftValue('))
const paidBody=member.slice(member.indexOf('async function submitPaidExpense(choice,record){'),
 member.indexOf('async function submitMemberFixedCost(item){'))
const sharedBody=approval.slice(approval.indexOf('async function submitIntent(operation,entry,target=null){'),
 approval.indexOf('// Caller clears only after its corresponding draft removal'))
const mutationBody=approval.slice(approval.indexOf('async function resumeInlineMutation('),
 approval.indexOf('defineExpose('))
const recognitionBody=member.slice(member.indexOf('async function recognizeMemberText('),
 member.indexOf('async function memberScanImage('))
const scanBody=member.slice(member.indexOf('async function memberScanImage('),
 member.indexOf('// Every displayed expense'))
assert.ok(paidBody.startsWith('async function submitPaidExpense('))
assert.ok(sharedBody.startsWith('async function submitIntent('))
function memberHarness({initial=null,persist,api}){
 const factory=new Function('initial','persist','api',`
  let pendingPaidEntry=initial
  const safeSpend=r=>({date:r.date,time:'',amount:r.amount,merchant:r.merchant,
    category:r.category,note:''})
  const props={user:{user_id:'member-a',household_id:'household-one'}}
  let memberDraftEpoch=0,alive=true
  const memberDraftLoaded={value:true}
  const memberDraftOwner={userId:'member-a',householdId:'household-one'}
  ${contextBody}
  const request=body=>({method:'POST',body:JSON.stringify(body)})
  const sharedMutationRef={value:null}
  const crypto={randomUUID:()=> '123e4567-e89b-42d3-a456-426614174000'}
  const persistMemberDraft=async()=>persist(pendingPaidEntry)
  ${paidBody}
  return {submit:submitPaidExpense,pending:()=>pendingPaidEntry,
   switchIdentity(){memberDraftEpoch++;props.user={user_id:'member-b',household_id:'household-two'};pendingPaidEntry=null}}
 `)
 return factory(initial,persist,api)
}
test('card prepare/submit response loss replays exactly one server request id after restart',async()=>{
 let latest=null,prepares=0,submits=0,accepted=0
 const save=async pending=>{latest=pending?structuredClone(pending):null}
 const api=async path=>{
  if(path==='card-purchases'){prepares++;return {prepared:{request_id:'request-1',status:'prepared'}}}
  if(path==='card-purchases/request-1/submit'){
   submits++;if(submits===1){accepted++;throw Error('network reply lost after server acceptance')}
   return {applied:false,status:'submitted_status_unknown'}
  }
  throw Error('unexpected route '+path)
 }
 const record={type:'expense',date:'2026-11-20',amount:490,
  merchant:'sample',category:'food',paymentSource:'member-card'}
 const choice={kind:'personal',account:{account_id:'card1',account_kind:'credit_card',version:1}}
 const first=memberHarness({persist:save,api})
 await assert.rejects(()=>first.submit(choice,record),/network reply lost/)
 assert.equal(prepares,1);assert.equal(submits,1);assert.equal(accepted,1)
 assert.equal(latest.requestId,'request-1')
 assert.equal(latest.acknowledged,false)
 const second=memberHarness({initial:latest,persist:save,api})
 const receipt=await second.submit(choice,record)
 assert.deepEqual(receipt,{type:'pending',receiptRef:'request:request-1'})
 assert.equal(latest.acknowledged,true)
 assert.equal(prepares,1,'must not prepare a new card purchase')
 const again=await second.submit(choice,record)
 assert.deepEqual(again,receipt)
 assert.equal(submits,2,'acknowledged receipt must not hit the network again')
})

test('no member card request is sent when first durable snapshot fails',async()=>{
 let apiCalls=0
 const h=memberHarness({persist:async()=>{throw Error('IndexedDB quota')},
  api:async()=>{apiCalls++;return {}}})
 await assert.rejects(()=>h.submit({kind:'personal',account:{account_kind:'credit_card'}},
  {date:'2026-11-20',amount:100,merchant:'sample',category:'food',paymentSource:'card'}),/IndexedDB quota/)
 assert.equal(apiCalls,0)
})

function approvalHarness({store,api,beforeRead=async()=>{},beforeWrite=async()=>{}}){
 const factory=new Function('store','api','beforeRead','beforeWrite',`
  let inlineRequest=null,identityEpoch=0,alive=true
  const props={userId:'member-a',householdId:'household-one'}
  const busy={value:false}
  const crypto={randomUUID:()=> '123e4567-e89b-42d3-a456-426614174000'}
  const post=data=>({method:'POST',body:JSON.stringify(data)})
  const readMemberDeviceState=async(u,h,slot)=>{
   await beforeRead();return structuredClone(store.get([u,h,slot].join(':')))
  }
  const writeMemberDeviceState=async(u,h,object,slot)=>{
   await beforeWrite();store.set([u,h,slot].join(':'),structuredClone(object))
  }
  const clearMemberDeviceState=async(u,h,slot)=>{store.delete([u,h,slot].join(':'))}
  const canonical=input=>structuredClone(input)
  const directNeutralTransfer=()=>{throw Error('unexpected neutral transfer')}
  ${sharedBody}
  ${mutationBody}
  return {submit:submitIntent,current:()=>inlineRequest,busy:()=>busy.value,
   mutate:submitMutation,restore:submitRestore,
   switchIdentity(){identityEpoch++;props.userId='member-b';props.householdId='household-two';inlineRequest=null;busy.value=false}}
 `)
 return factory(store,api,beforeRead,beforeWrite)
}
test('HomeFlow approval lost response retains same proposal and retry key after restart',async()=>{
 const store=new Map()
 let prepares=0,submits=0
 const api=async path=>{
  if(path==='/api/family-finance/shared-mutation-requests'){
   prepares++;return {prepared:{applied:false,proposal_id:'proposal-1',status:'prepared'}}
  }
  if(path==='/api/family-finance/shared-mutation-requests/proposal-1/submit'){
   submits++;if(submits===1)throw Error('response lost')
   return {applied:false,status:'submitted_status_unknown'}
  }
  throw Error('unexpected '+path)
 }
 const entry={date:'2026-11-20',time:'',amount:320,type:'expense',category:'food',merchant:'store',note:''}
 const first=approvalHarness({store,api})
 await assert.rejects(()=>first.submit('create',entry),/response lost/)
 assert.equal(prepares,1)
 assert.equal(store.size,1)
 const stored=[...store.values()][0]
 assert.equal(stored.proposalId,'proposal-1')
 const second=approvalHarness({store,api})
 await assert.rejects(()=>second.submit('create',{...entry,amount:321}),
  /元の内容で再試行|申請結果/)
 assert.equal(store.size,1,'unknown prior outcome must block a changed intent')
 const done=await second.submit('create',entry)
 assert.deepEqual(done,{proposalId:'proposal-1',status:'submitted_status_unknown'})
 assert.equal(prepares,1)
 assert.equal(submits,2)
 assert.equal((await second.submit('create',entry)).status,'submitted_status_unknown')
 assert.equal(submits,2,'acknowledged intent is never submitted twice')
})

const retryEntry={date:'2026-11-20',time:'',amount:320,type:'expense',category:'food',merchant:'store',note:''}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}

test('repeated local storage failures never let an in-memory approval bypass persistence',async()=>{
 const store=new Map();let requests=0,writes=0
 const h=approvalHarness({store,beforeWrite:async()=>{writes++;throw Error('disk full')},
  api:async()=>{requests++;throw Error('must not send')}})
 await assert.rejects(()=>h.submit('create',retryEntry),/disk full/)
 const key=h.current().key
 await assert.rejects(()=>h.submit('create',retryEntry),/disk full/)
 assert.equal(h.current().key,key)
 assert.equal(writes,2)
 assert.equal(requests,0)
 assert.equal(store.size,0)
})

test('an acknowledged approval is persisted again after its last disk write failed',async()=>{
 const store=new Map();let writes=0,requests=0
 const h=approvalHarness({store,beforeWrite:async()=>{
  if(++writes===3)throw Error('ack write interrupted')
 },api:async path=>{
  requests++
  return path.endsWith('/submit')?{applied:false,status:'submitted_status_unknown'}:
   {prepared:{applied:false,proposal_id:'proposal-ack',status:'prepared'}}
 }})
 await assert.rejects(()=>h.submit('create',retryEntry),/ack write interrupted/)
 assert.equal(requests,2)
 assert.equal([...store.values()][0].acknowledged,false)
 const retry=await h.submit('create',retryEntry)
 assert.equal(retry.proposalId,'proposal-ack')
 assert.equal([...store.values()][0].acknowledged,true)
 assert.equal(requests,2,'a confirmed approval must not be resubmitted')
})

test('switching accounts while an approval key is being persisted prevents any network write',async()=>{
 const gate=deferred(),entered=deferred(),store=new Map();let requests=0
 const h=approvalHarness({store,beforeWrite:async()=>{entered.resolve();await gate.promise},
  api:async()=>{requests++;throw Error('must not send')}})
 const attempt=h.submit('create',retryEntry)
 await entered.promise
 h.switchIdentity();gate.resolve()
 await assert.rejects(()=>attempt,/アカウントが変更/)
 assert.equal(requests,0)
 assert.equal(h.current(),null)
 assert.equal(h.busy(),false)
 assert.deepEqual([...store.keys()],['member-a:household-one:shared-inline'])
})

test('a late approval prepare response cannot submit or change the new member state',async()=>{
 const gate=deferred(),entered=deferred(),store=new Map();let requests=0
 const h=approvalHarness({store,api:async()=>{
  requests++;entered.resolve();await gate.promise
  return {prepared:{applied:false,proposal_id:'old-member-proposal',status:'prepared'}}
 }})
 const attempt=h.submit('create',retryEntry)
 await entered.promise
 await assert.rejects(()=>h.submit('create',retryEntry),/前の申請を処理中/)
 h.switchIdentity();gate.resolve()
 await assert.rejects(()=>attempt,/アカウントが変更/)
 assert.equal(requests,1)
 assert.equal(h.current(),null)
 assert.equal([...store.values()][0].proposalId,null,'keep original key for the original member to recover')
})

test('lost prepare response reuses the original account version after restart',async()=>{
 let saved=null,attempts=0;const bodies=[]
 const persist=async pending=>{saved=structuredClone(pending)}
 const api=async(path,options)=>{
  assert.equal(path,'card-purchases')
  bodies.push(JSON.parse(options.body))
  if(++attempts===1)throw Error('prepare reply lost')
  return {prepared:{request_id:'original-request',status:'submitted_status_unknown',approval_id:'confirmed-approval'}}
 }
 const record={...retryEntry,paymentSource:'personal:card1'}
 const choice={kind:'personal',account:{account_id:'card1',account_kind:'credit_card',version:1}}
 const first=memberHarness({persist,api})
 await assert.rejects(()=>first.submit(choice,record),/prepare reply lost/)
 assert.equal(saved.payload.account_version,1)
 const second=memberHarness({initial:saved,persist,api})
 const receipt=await second.submit({...choice,account:{...choice.account,version:2}},record)
 assert.equal(receipt.receiptRef,'request:original-request')
 assert.deepEqual(bodies[1],bodies[0],'all request fields, not just its key, are frozen')
})

test('a paid request stops if account changes during persistence or network response',async()=>{
 for(const phase of ['persist','network']){
  const entered=deferred(),gate=deferred();let writes=0,requests=0
  const h=memberHarness({persist:async()=>{
   writes++
   if(phase==='persist'){entered.resolve();await gate.promise}
  },api:async()=>{
   requests++;entered.resolve();await gate.promise
   return {prepared:{request_id:'original-request',status:'prepared'}}
  }})
  const attempt=h.submit({kind:'personal',account:{account_id:'card1',account_kind:'credit_card',version:1}},
   {...retryEntry,paymentSource:'personal:card1'})
  await entered.promise;h.switchIdentity();gate.resolve()
  await assert.rejects(()=>attempt,/アカウントが変更/)
  assert.equal(requests,phase==='persist'?0:1)
  assert.equal(writes,1,'a late response cannot persist under the new actor')
  assert.equal(h.pending(),null)
 }
})

test('an already posted card purchase recovers its receipt without creating another approval',async()=>{
 let saved=null,calls=0
 const h=memberHarness({persist:async pending=>{saved=structuredClone(pending)},api:async path=>{
  calls++;assert.equal(path,'card-purchases')
  return {prepared:{request_id:'posted-request',status:'applied',applied:true,entry_id:19}}
 }})
 const choice={kind:'personal',account:{account_id:'card1',account_kind:'credit_card',version:1}}
 const record={...retryEntry,paymentSource:'personal:card1'}
 assert.deepEqual(await h.submit(choice,record),{type:'applied',receiptRef:'request:posted-request'})
 assert.equal(saved.applied,true)
 const restarted=memberHarness({initial:saved,persist:async()=>{},api:async()=>{throw Error('must not send')}})
 assert.equal((await restarted.submit(choice,record)).type,'applied')
 assert.equal(calls,1)
})

test('a restarted shared edit replays its original version after the ledger has changed',async()=>{
 for(const operation of ['update','delete','restore']){
  const resource='a'.repeat(32),entry=operation==='update'?retryEntry:null
  const stored={userId:'member-a',householdId:'household-one',
   snapshot:JSON.stringify({operation,entry,resource_id:resource,expected_version:1}),
   key:'shared-entry:123e4567-e89b-42d3-a456-426614174000',proposalId:null,acknowledged:false}
  const store=new Map([['member-a:household-one:shared-inline',stored]]),calls=[]
  const h=approvalHarness({store,api:async(path,options)=>{
   calls.push({path,body:options?.body&&JSON.parse(options.body)})
   if(path.startsWith('/api/family-finance/shared-entries'))return {action:{
    resource_id:resource,entry_id:1,version:2,state:operation==='delete'?'deleted':'active',entry:retryEntry}}
   assert.equal(path,'/api/family-finance/shared-mutation-requests')
   return {prepared:{proposal_id:'original-proposal',applied:false,
    status:'submitted_status_unknown',homeflow_approval_id:'original-approval'}}
  }})
  const receipt=operation==='restore'
   ?await h.restore({resource_id:resource,entry_id:1,version:1,state:'deleted'})
   :await h.mutate(operation,{id:1,date:retryEntry.date},entry)
  assert.equal(receipt.proposalId,'original-proposal')
  assert.equal(calls.length,2,'recover the original request before any new pending/version gates')
  assert.equal(calls[1].body.expected_version,1)
  assert.equal(calls[1].body.idempotency_key,stored.key)
  assert.equal(store.values().next().value.acknowledged,true)
 }
})

test('an identity switch during ledger lookup cannot submit the old member edit or restore',async()=>{
 for(const operation of ['update','restore']){
  const entered=deferred(),gate=deferred(),store=new Map();let calls=0
  const resource='a'.repeat(32)
  const h=approvalHarness({store,api:async()=>{
   calls++;entered.resolve();await gate.promise
   return {action:{resource_id:resource,entry_id:1,version:1,
    state:operation==='restore'?'deleted':'active',entry:retryEntry}}
  }})
  const attempt=operation==='restore'
   ?h.restore({resource_id:resource,entry_id:1,version:1,state:'deleted'})
   :h.mutate('update',{id:1,date:retryEntry.date},retryEntry)
  await entered.promise;h.switchIdentity();gate.resolve()
  await assert.rejects(()=>attempt,/アカウントが変更/)
  assert.equal(calls,1)
  assert.equal(store.size,0)
 }
})

function textHarness({pending=null,storedApproval=null,persist=async()=>{},ocr=async()=>''}={}){
 const factory=new Function('pending','storedApproval','persist','ocr',`
  const ref=value=>({value})
  let pendingPaidEntry=pending,memberDraftEpoch=0,alive=true
  const props={user:{user_id:'member-a',household_id:'household-one'}}
  let memberDraftOwner={userId:'member-a',householdId:'household-one'}
  const memberDraftLoaded=ref(true),memberEntryPending=ref(false),memberOcrBusy=ref(false)
  const memberEntryError=ref(''),memberEntryNotice=ref(''),memberRawText=ref('parsed text')
  const memberEntries=ref([{...${JSON.stringify(retryEntry)},paymentSource:'cash'}])
  const memberOcrWarning=ref(''),memberOcrStatus=ref(''),memberAiEnabled=ref(false)
  const memberInputMode=ref('manual'),memberScanMode=ref('statement')
  const memberScanPaymentSource=ref('cash'),memberImportPaymentSource=ref('cash')
  const memberPaymentOptions=ref([{value:'cash'}])
  const readMemberDeviceState=async()=>storedApproval
  const persistMemberDraft=async rows=>persist(rows)
  const parseNamedExpenseBlocks=()=>({rows:[${JSON.stringify({...retryEntry,amount:999})}]})
  const parseRepeatedExpense=()=>null
  const newEntry=()=>({type:'expense',paymentSource:'cash'})
  const normalizedMemberCategory=(_,value)=>value
  const applyMemberMerchantRule=()=>{}
  const ocrImage=ocr
  const window={confirm:()=>true}
  ${contextBody}
  ${recognitionBody}
  ${scanBody}
  return {recognize:recognizeMemberText,scan:memberScanImage,
   entries:()=>memberEntries.value,raw:()=>memberRawText.value,error:()=>memberEntryError.value,
   busy:()=>memberEntryPending.value||memberOcrBusy.value,
   switchIdentity(){memberDraftEpoch++;props.user={user_id:'member-b',household_id:'household-two'};
    memberDraftOwner={userId:'member-b',householdId:'household-two'};
    pendingPaidEntry=null;memberEntries.value=[];memberRawText.value='new member text';
    memberEntryError.value='';memberEntryPending.value=false;memberOcrBusy.value=false}}
 `)
 return factory(pending,storedApproval,persist,ocr)
}

test('text recognition cannot replace a draft with an unresolved payment or approval',async()=>{
 for(const options of [{pending:{key:'pending'}},{storedApproval:{acknowledged:false}}]){
  let writes=0
  const h=textHarness({...options,persist:async()=>{writes++}})
  assert.equal(await h.recognize(),false)
  assert.match(h.error(),/送信結果が未確認/)
  assert.equal(h.entries()[0].amount,320)
  assert.equal(writes,0)
  assert.equal(h.busy(),false)
 }
})

test('failed persistence keeps the original draft when replacing it with recognized text',async()=>{
 const h=textHarness({persist:async()=>{throw Error('disk full')}})
 assert.equal(await h.recognize(),false)
 assert.equal(h.entries()[0].amount,320)
 assert.match(h.error(),/disk full/)
})

test('a late OCR result never appears in another member draft after an account switch',async()=>{
 const entered=deferred(),gate=deferred()
 const h=textHarness({ocr:async()=>{entered.resolve();await gate.promise;return 'private old member receipt'}})
 const attempt=h.scan({target:{files:[{name:'receipt.jpg'}],value:'receipt.jpg'}})
 await entered.promise;h.switchIdentity();gate.resolve();await attempt
 assert.equal(h.raw(),'new member text')
 assert.deepEqual(h.entries(),[])
 assert.equal(h.error(),'')
 assert.equal(h.busy(),false)
})
