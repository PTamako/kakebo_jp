<script setup>
import {computed,ref,watch,onMounted,onBeforeUnmount} from 'vue'
import {cardRuleRows,cardRuleToday,CARD_RULE_STATUS_LABELS,cardRuleYen,cardRulePeriodLabel,sortCardRuleRows} from './card-alert-rule-view.js'
const props=defineProps({
 card:{type:String,default:''},closingDay:{type:[String,Number],default:'末日'},
 active:{type:Boolean,default:false},api:{type:Function,required:true},refreshKey:{type:String,default:''}
})
const settings=ref(null),loading=ref(false),error=ref(false),today=ref(cardRuleToday())
let sequence=0,timer=null
async function refresh(){
 const seq=++sequence,card=props.card
 settings.value=null;error.value=false;loading.value=false
 if(!props.active||!card)return
 loading.value=true
 try{
  const data=await props.api('credit-card-spending-alerts?name='+encodeURIComponent(card))
  if(seq!==sequence)return
  if(data?.name!==card||!Number.isSafeInteger(data.version)||data.version<0)throw Error('invalid_alert_settings')
  settings.value=data.version>0?data:null
 }catch{if(seq===sequence)error.value=true}
 finally{if(seq===sequence)loading.value=false}
}
watch([()=>props.active,()=>props.card,()=>props.closingDay,()=>props.refreshKey,today],refresh,{immediate:true})
function onDay(){today.value=cardRuleToday()}
function onVisibility(){if(document.visibilityState==='visible'){const before=today.value;onDay();if(before===today.value&&props.active)void refresh()}}
onMounted(()=>{timer=setInterval(onDay,60000);document.addEventListener('visibilitychange',onVisibility)})
onBeforeUnmount(()=>{sequence++;clearInterval(timer);document.removeEventListener('visibilitychange',onVisibility)})
const rows=computed(()=>settings.value?.name===props.card?cardRuleRows(settings.value,props.closingDay,today.value):[])
const current=computed(()=>sortCardRuleRows(rows.value.filter(row=>row.status!=='ended')))
const archived=computed(()=>sortCardRuleRows(rows.value.filter(row=>row.status==='ended')))
</script>
<template>
 <section v-if="active&&(loading||error||rows.length)" class="card-rule-usage" aria-label="通知ルール別利用額">
  <h3>通知ルール別利用額</h3>
  <p v-if="loading" role="status">集計中…</p>
  <div v-else-if="error" class="card-rule-usage-error"><p role="status">利用額を取得できません。</p><button type="button" @click="refresh">再読込</button></div>
  <template v-else>
   <div v-for="row in current" :key="row.key" class="card-rule-usage-row">
    <div class="card-rule-usage-top"><strong>{{row.name}}</strong><small>{{CARD_RULE_STATUS_LABELS[row.status]}}</small></div>
    <small>{{cardRulePeriodLabel(row.period)}}</small>
    <div v-if="row.status!=='upcoming'" class="card-rule-usage-top"><span>利用額</span><output>{{cardRuleYen(row.amount)}}</output></div>
    <div v-if="row.amount!==null&&row.upper!==null" class="card-rule-meter" role="progressbar" :aria-label="row.name+' 上限までの利用額'" :aria-valuemin="0" :aria-valuemax="row.upper" :aria-valuenow="Math.min(row.amount,row.upper)">
     <span :class="{exceeded:row.amount>row.upper}" :style="{width:Math.min(100,row.amount/row.upper*100)+'%'}"></span>
    </div>
    <div class="card-rule-usage-limits">
     <small v-if="row.lower!==null">下限 {{cardRuleYen(row.lower)}}<template v-if="row.amount!==null&&row.status==='active'"> · {{row.amount>=row.lower?'達成':'あと '+cardRuleYen(row.lower-row.amount)}}</template></small>
     <small v-if="row.upper!==null">上限 {{cardRuleYen(row.upper)}}<template v-if="row.amount!==null"> · {{row.amount>row.upper?'超過 '+cardRuleYen(row.amount-row.upper):'残り '+cardRuleYen(row.upper-row.amount)}}</template></small>
    </div>
   </div>
   <details v-if="archived.length" class="card-rule-usage-archive">
    <summary>終了済み（{{archived.length}}）</summary>
    <div v-for="row in archived" :key="row.key" class="card-rule-usage-row">
     <div class="card-rule-usage-top"><strong>{{row.name}}</strong><output>{{cardRuleYen(row.amount)}}</output></div>
     <small>{{cardRulePeriodLabel(row.period)}}</small>
     <small v-if="row.lower!==null">下限 {{cardRuleYen(row.lower)}}<template v-if="row.amount!==null"> · {{row.amount>=row.lower?'達成':'未達成'}}</template></small>
     <small v-if="row.upper!==null">上限 {{cardRuleYen(row.upper)}}<template v-if="row.amount!==null&&row.amount>row.upper"> · 超過 {{cardRuleYen(row.amount-row.upper)}}</template></small>
    </div>
   </details>
   <small class="card-rule-usage-note">ルールごとの期間集計（締め月の利用額とは別集計）</small>
  </template>
 </section>
</template>
<style scoped>
.card-rule-usage{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:8px;padding:12px 0 0;border-top:1px solid var(--line);color:var(--ink);font-size:13px}
.card-rule-usage h3{font-size:14px;margin:0}
.card-rule-usage-row{display:grid;grid-template-columns:minmax(0,1fr);gap:5px;min-width:0;border:1px solid var(--line);background:var(--paper);border-radius:11px;padding:10px}
.card-rule-usage-top{display:flex;align-items:baseline;justify-content:space-between;gap:6px;min-width:0;flex-wrap:wrap}
.card-rule-usage-top strong{overflow-wrap:anywhere;min-width:0}
.card-rule-usage output{font-size:17px;font-weight:750;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.card-rule-usage small{color:var(--muted);font-size:11px;overflow-wrap:anywhere}
.card-rule-usage-limits{display:flex;flex-direction:column;gap:3px}
.card-rule-meter{height:5px;background:var(--line);border-radius:10px;overflow:hidden}
.card-rule-meter span{display:block;height:100%;background:var(--blue);border-radius:10px}
.card-rule-meter span.exceeded{background:#b6294b}
.card-rule-usage-archive summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-weight:700}
.card-rule-usage-archive summary:after{content:'⌄';margin-left:auto}
.card-rule-usage-archive .card-rule-usage-row{margin-bottom:6px}
.card-rule-usage-error{display:flex;align-items:center;justify-content:space-between;gap:6px}
.card-rule-usage-error button{min-height:44px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);padding:6px 10px}
</style>
