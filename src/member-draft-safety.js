// Durable household-member drafts: deliberately store text/typed fields only.
// Image Blobs remain explicitly user-supplied and must be reselected after a
// restart; do not turn an OCR-only operation into an R2 upload.
export function memberDraftSnapshot({userId,householdId,forms=[],rawText='',inputMode='manual',pendingPaidEntry=null}) {
  if(!userId||!householdId||!Array.isArray(forms))throw Error('家族の下書きが無効です')
  const cleanForms=forms.slice(0,150).map(form=>{
    const {receiptImage,receiptFileName,showReceiptAttachment,...record}=form||{}
    return JSON.parse(JSON.stringify(record))
  })
  return {
    version:1,userId,householdId,updatedAt:Date.now(),
    forms:cleanForms,rawText:String(rawText||'').slice(0,100000),
    inputMode:inputMode==='scan'?'scan':'manual',
    pendingPaidEntry:pendingPaidEntry ? JSON.parse(JSON.stringify(pendingPaidEntry)) : null
  }
}
export function verifiedMemberDraft(saved,userId,householdId) {
  if(!saved||saved.version!==1||saved.userId!==userId||
     saved.householdId!==householdId||!Array.isArray(saved.forms)||
     saved.forms.length>150||typeof saved.rawText!=='string'||
     saved.rawText.length>100000||
     !['manual','scan'].includes(saved.inputMode))return null
  const pending=saved.pendingPaidEntry
  if(pending){
    let original
    try{original=JSON.parse(pending.snapshot)}catch{return null}
    if(!original||original.user!==userId||typeof original.source!=='string'||
      !original.entry||typeof original.entry!=='object'||
      !/^member-spend:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(pending.key||'')||
      (pending.requestId!=null&&typeof pending.requestId!=='string'))return null
    if(pending.payload){
      const payload=pending.payload,prepaid=pending.path==='prepaid-actions'
      if(!['prepaid-actions','card-purchases'].includes(pending.path)||
        payload.expected_user_id!==userId||payload.idempotency_key!==pending.key||
        original.source!=='personal:'+(prepaid?payload.prepaid_account_id:payload.account_id)||
        ['date','merchant','category','note'].some(k=>payload[k]!==original.entry[k])||
        payload.amount_jpy!==original.entry.amount||
        !Number.isSafeInteger(prepaid?payload.prepaid_version:payload.account_version)||
        (prepaid?payload.prepaid_version:payload.account_version)<1||
        prepaid&&payload.action!=='spend')return null
    }
  }
  return {
    forms:saved.forms.map(x=>({...x,receiptImage:null,receiptFileName:''})),
    rawText:saved.rawText,inputMode:saved.inputMode,
    pendingPaidEntry:pending||null
  }
}
export function memberRetrySnapshot({operation,entry,resourceId=null,expectedVersion=0}) {
  return JSON.stringify({operation,entry,resource_id:resourceId,expected_version:expectedVersion})
}
