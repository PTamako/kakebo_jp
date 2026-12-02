// The same OCR engine and daily quota as the original owner input page,
// authenticated by the member's verified HomeFlow session at the parent router.
import {recognizeWithGemma,gemmaFailure,GEMMA_MODEL} from '../gemma-ocr.js'
import {readAiOcrFormData,OcrBoundaryError} from '../ai-ocr-request.js'
import {aiQuotaState,reserveAiAttempt} from '../ai-quota.js'
const reply=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store'}})
export async function familyMemberAiOcr(request,env,url,user,parts){
 if(!user?.user_id||!['member','owner'].includes(user.role))
  return reply({ok:false,error:'認証が必要です'},403)
 if(parts.length===2&&parts[1]==='quota'&&request.method==='GET'){
  try{return reply({ok:true,...await aiQuotaState(env.DB,env)})}
  catch{return reply({ok:false,error:'AI利用枠を確認できません'},503)}
 }
 if(parts.length!==1||request.method!=='POST')return reply({ok:false,error:'Not found'},404)
 if(request.headers.get('origin')!==url.origin)
  return reply({ok:false,error:'リクエスト元を確認してください'},403)
 if(!env.AI)return reply({ok:false,error:'AI接続が未設定です'},503)
 let body
 try{body=await readAiOcrFormData(request)}
 catch(e){return e instanceof OcrBoundaryError
  ? reply({ok:false,error:e.message,code:e.code},e.status)
  : reply({ok:false,error:'画像を読み込めませんでした',code:'input'},400)}
 const f=body.get('image'),rawMode=body.get('mode')
 const mode=['receipt','statement'].includes(rawMode)?rawMode:'statement'
 if(!f||typeof f.arrayBuffer!=='function'||
  !['image/jpeg','image/png','image/webp'].includes(f.type)||
  f.size<1||f.size>4*1024*1024)
  return reply({ok:false,error:'JPEG・PNG・WebP画像（4MB以下）を選択してください'},400)
 try{
  const quota=await reserveAiAttempt(env.DB,env)
  if(!quota.allowed)return reply({ok:false,error:'本日のAI画像認識の上限に達しました',code:'daily_limit'},429)
 }catch{return reply({ok:false,error:'AI使用枠を確認できません'},503)}
 const requestId=crypto.randomUUID(),started=Date.now()
 try{
  const text=await recognizeWithGemma(env.AI,await f.arrayBuffer(),f.type,mode)
  return reply({ok:true,text,engine:'gemma4',request_id:requestId,duration_ms:Date.now()-started})
 }catch(e){
  const failure=gemmaFailure(e)
  console.error('Member AI OCR failed',{category:failure.code,model:GEMMA_MODEL,request_id:requestId,duration_ms:Date.now()-started,automatic_retries:0})
  return reply({ok:false,...failure,request_id:requestId},failure.code==='timeout'?504:502)
 }
}
