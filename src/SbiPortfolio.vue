<script setup>
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import { notify, NOTIFICATION_DURATION } from './notifications.js'
import { autoNavSupported, KNOWN_MANUAL_NAV_FUNDS } from './fund-nav-coverage.js'
import { fundNavReferences } from './fund-nav-reference.js'
import { groupFundHoldings } from './sbi-fund-groups.js'
import { parseSbiHoldingsText } from './sbi-holdings-import.js'
import { parseSbiFundDetailText, applySbiFundDetailUpdates } from './sbi-fund-detail-import.js'
import { ocrImage } from './parse.js'
import { compressReceiptImage } from './receipt-image.js'
import MobileChoiceSegments from './MobileChoiceSegments.vue'
import MobileChoiceSheet from './MobileChoiceSheet.vue'

const props = defineProps({
  api: { type: Function, required: true },
  transferLoading: { type: Boolean, default: false },
  refreshKey: { type: Number, default: 0 },
  activeView: { type: String, default: 'funds', validator: value => ['funds','wallets','plans'].includes(value) },
  memberMode: {type:Boolean,default:false},
  onMemberCreate: {type:Function,default:null},
  onMemberEdit: {type:Function,default:null}
})
const emit = defineEmits(['summary'])
// The same persisted AI preference and D1-backed daily budget are shared with
// the receipt/statement OCR on the home screen. Never track a second count.
const aiContext = inject('kakeibo-page-context', null)
const useAi = computed(() => aiContext?.aiOcrEnabled?.value === true)
const quota = computed(() => aiContext?.aiQuota?.value || null)
const refreshSharedQuota = async () => { if (aiContext?.refreshAiQuota) await aiContext.refreshAiQuota() }
const changeAiMode = enabled => {
  if (bulkBusy.value || saving.value) return
  aiContext?.setAiOcrEnabled?.(enabled)
}
const aiExhausted = computed(() => quota.value !== null && quota.value.remaining <= 0)
const showAllHoldings = ref(false), showAllPlans = ref(false), showAllTransfers = ref(false), showAllActivity = ref(false)
const expandedHolding = ref('')
const navSupport = ref({})
const holdingKey = h => h.fund_code + ':' + h.account_type
const today = () => new Date().toLocaleDateString('sv-SE')
const month = ref(today().slice(0, 7))
const activityMonthLabel = computed(() => month.value ? month.value.slice(0,4)+'年'+Number(month.value.slice(5,7))+'月' : '月を選択')
const data = ref(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const editing = ref('')
const existingIdentity = ref(false)
const knownFunds = [
  { code:'0331418A', name:'eMAXIS Slim 全世界株式（オール・カントリー）', account:'tsumitate' },
  { code:'03311187', name:'eMAXIS Slim 米国株式（S&P500）', account:'tsumitate' },
  { code:'0331A172', name:'eMAXIS Slim 先進国債券インデックス（除く日本）', account:'growth' },
  { code:'04317188', name:'iFreeNEXT NASDAQ100インデックス', account:'tsumitate' }
]
const nextMonth = value => {
  const [year,month] = value.split('-').map(Number)
  return new Date(Date.UTC(year,month,1)).toISOString().slice(0,7)
}
const emptyPlan = () => ({fundCode:'',fundName:'',accountType:'tsumitate',monthlyAmount:0,orderDay:9,enabled:true,effectiveMonth:month.value})
const emptyHolding = () => ({fundCode:'',fundName:'',accountType:'tsumitate',units:0,acquisitionCost:0})
const emptyPrice = () => ({fundCode:'',navPer10000:0,priceDate:today()})
const plan = ref(emptyPlan())
const holding = ref(emptyHolding())
const price = ref(emptyPrice())
const priceFundName = ref('')
const editingTransfer = ref(null)
const newPurchaseMonth = ref('')
const purposeEntryId = ref(null)
const chosenPurpose = ref('monthly')
const emptyActivity = (purpose='purchase') => ({
  purpose, date:today(), effectiveDate:today(), amount:0, paymentSource:'',
  fundName:'', note:'', clientRequestId:''
})
const activity = ref(emptyActivity())
const activePaymentOptions = computed(() => [
  {value:'',label:'未設定'},
  ...(aiContext?.paymentSources?.value||[]).filter(name=>name!=='ポイント還元').map(name=>({value:name,label:name}))
])
const activityOptions = [
  {value:'purchase',label:'追加買付'},
  {value:'monthly',label:'毎月の積立'}
]
const monthlyTransfers = computed(() => (data.value?.transfers||[]).filter(t=>t.kind==='monthly'))
const investmentActivities = computed(() => (data.value?.transfers||[]).filter(t=>t.kind==='purchase'||t.kind==='point'))
const purposeLabel = purpose => ({
  purchase:'追加買付',point:'ポイント買付',monthly:'毎月の積立'
})[purpose]||'資産移動'
const yen = value => '¥' + Number(value || 0).toLocaleString('ja-JP')
const signYen = value => (Number(value) >= 0 ? '+' : '−') + yen(Math.abs(Number(value) || 0))
const accountLabel = code => code === 'growth' ? '成長投資枠' : code === 'combined' ? '成長＋つみたて（合算）' : 'つみたて投資枠'
const shortFundName = item => ({
  '0331418A': 'オール・カントリー',
  '03311187': '米国株式（S&P500）',
  '0331A172': '先進国債券（除く日本）',
  '04317188': 'NASDAQ100'
})[item.fund_code] || item.fund_name
const navReferences = (code,name) => fundNavReferences(code,name)
// Short, consistent labels in all mobile forms; complete destination name stays accessible.
const navLinkLabel = link => link.kind === 'broker' ? 'SBI' : link.kind === 'quotes' ? 'Yahoo!' : link.kind === 'search' ? '検索' : '公式'
const shouldShowNavReferences = code => ['manual','unknown'].includes(navMode(code))
const sourceLabel = source => ['official_mufg','official_daiwa'].includes(source) ? '公式取得済' : source === 'manual' ? '手入力' : source === 'sbi_screenshot' ? '初期記録' : '価格未取得'
// Never claim that an unknown fund is manual-only without trying the
// official read-only provider lookup. A network failure remains "確認不可".
const navMode = code => {
  if(props.memberMode)return /^[A-Z0-9]{8}$/.test(String(code||''))?'manual':'invalid'
  const fundCode=String(code||'').trim().toUpperCase()
  if (!/^[A-Z0-9]{8}$/.test(fundCode)) return 'invalid'
  if (autoNavSupported(fundCode)) return 'auto'
  if (fundCode==='04317188' && holdingsData.value.some(h=>h.fund_code===fundCode&&h.source==='official_daiwa')) return 'auto'
  if (Object.hasOwn(KNOWN_MANUAL_NAV_FUNDS,fundCode)) return 'manual'
  return navSupport.value[fundCode] || 'checking'
}
const navModeLabel = code => ({
  auto:'自動取得対象', manual:'手動入力',
  checking:'確認中…', unknown:'確認できません', invalid:'コード入力待ち'
})[navMode(code)]
const navModeHelp = code => ({
  auto:'公式データを取得済みです。基準日をご確認ください。保有口数と取得金額は手入力です。',
  manual:'公式取得が未確認です。取得できない場合は「詳細」から基準価額を手入力してください。',
  checking:'公式APIに接続して取得可否を確認しています。',
  unknown:'公式APIの接続確認に失敗しました。時間をおいて再確認するか、基準価額を手入力してください。',
  invalid:'8文字の銘柄コードを入力すると、公式APIの対応状況を確認します。'
})[navMode(code)]
async function checkNavSupport(code,force=false) {
  if(props.memberMode)return
  const normalized=String(code||'').trim().toUpperCase()
  if(!/^[A-Z0-9]{8}$/.test(normalized) ||
     autoNavSupported(normalized) || Object.hasOwn(KNOWN_MANUAL_NAV_FUNDS,normalized))return
  if(!force && navSupport.value[normalized])return
  navSupport.value={...navSupport.value,[normalized]:'checking'}
  try{
    const result=await props.api('investment-portfolio/nav-eligibility?fundCode='+encodeURIComponent(normalized))
    const status=['auto','manual'].includes(result?.status)?result.status:'unknown'
    navSupport.value={...navSupport.value,[normalized]:status}
  }catch{
    navSupport.value={...navSupport.value,[normalized]:'unknown'}
  }
}
function toggleHoldingDetail(fund) {
  const code=fund.fund_code
  expandedHolding.value=expandedHolding.value===code?'':code
}
let checkTimer=null
watch(() => holding.value.fundCode,code=>{
  if(checkTimer!==null)clearTimeout(checkTimer)
  if(editing.value==='holding'&&/^[A-Z0-9]{8}$/.test(String(code||'').trim().toUpperCase()))
    checkTimer=setTimeout(()=>{void checkNavSupport(code)},450)
})
watch(() => plan.value.fundCode, code => {
  if(checkTimer!==null)clearTimeout(checkTimer)
  if(editing.value==='plan'&&/^[A-Z0-9]{8}$/.test(String(code||'').trim().toUpperCase()))
    checkTimer=setTimeout(()=>{void checkNavSupport(code)},450)
})

const holdingsData = computed(() => data.value?.holdings || [])
watch(holdingsData,holdings=>{
  for(const code of new Set(holdings.map(h=>h.fund_code)))
    void checkNavSupport(code)
})

const fundGroups = computed(() => groupFundHoldings(holdingsData.value))
const visibleHoldings = computed(() => showAllHoldings.value ? fundGroups.value : fundGroups.value.slice(0,2))
const accountSummary = fund => {
  const accounts = fund.accounts.map(h=>h.account_type)
  if (accounts.includes('growth') && accounts.includes('tsumitate')) return '成長・つみたて'
  return accounts.map(accountLabel).join('・')
}
const totalAcquisition = computed(() => holdingsData.value.reduce((sum,h) => sum + Number(h.acquisition_cost || 0),0))
const returnRatio = computed(() => data.value?.valuation?.pnl == null || !totalAcquisition.value ? null : data.value.valuation.pnl / totalAcquisition.value * 100)
const allocationColors = ['var(--blue)', 'var(--teal)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)']
const allocationRows = computed(() => {
  const total = data.value?.valuation?.value
  if (total == null || total <= 0 || !fundGroups.value.length) return []
  if (fundGroups.value.some(fund => fund.market_value == null || !Number.isFinite(Number(fund.market_value)))) return []
  return fundGroups.value.map((fund, index) => ({
    key: fund.fund_code,
    name: shortFundName(fund),
    ratio: Math.max(0, Number(fund.market_value) / total * 100),
    color: allocationColors[index % allocationColors.length]
  }))
})
const bulkRows = ref([])
const importedScreenshotKeys = ref([])
const scannedFundCount = computed(() => new Set(importedScreenshotKeys.value.map(key => key.split(':')[0])).size)
const bulkPreviewGroups = computed(() => {
  const groups = new Map()
  for (const row of bulkChanged.value) {
    if (!groups.has(row.fundCode)) groups.set(row.fundCode, {fundCode:row.fundCode,fundName:row.fundName,accounts:[]})
    groups.get(row.fundCode).accounts.push(row)
  }
  return [...groups.values()]
})
const bulkText = ref('')
const bulkWarning = ref('')
const bulkInfo = ref('')
const bulkBusy = ref(false)
const bulkChanged = computed(() => bulkRows.value.filter(row =>
  Number.isSafeInteger(Number(row.units)) && Number.isSafeInteger(Number(row.acquisitionCost)) &&
  (Number(row.units)!==row.expectedUnits || Number(row.acquisitionCost)!==row.expectedAcquisitionCost)))
function openBulk() {
  if (!holdingsData.value.length) return
  error.value = ''
  bulkText.value = ''
  importedScreenshotKeys.value = []
  bulkWarning.value = ''
  bulkInfo.value = ''
  void refreshSharedQuota()
  bulkRows.value = holdingsData.value.map(h => ({
    fundCode:h.fund_code,accountType:h.account_type,fundName:h.fund_name,
    units:Number(h.units),acquisitionCost:Number(h.acquisition_cost),
    expectedUnits:Number(h.units),expectedAcquisitionCost:Number(h.acquisition_cost)
  }))
  editing.value = 'bulk'
}
function applyBulkText() {
  const {updates,warnings} = parseSbiHoldingsText(bulkText.value,holdingsData.value)
  bulkWarning.value = warnings.join(' / ')
  if(!updates.length) {
    bulkInfo.value = '一致する銘柄と口数・取得金額を読み取れませんでした。SBIの保有画面を確認してください。'
    return
  }
  const incoming = new Map(updates.map(h => [h.fundCode+':'+h.accountType,h]))
  bulkRows.value = bulkRows.value.map(row => {
    const update = incoming.get(row.fundCode+':'+row.accountType)
    return update ? {...row,units:update.units,acquisitionCost:update.acquisitionCost} : row
  })
  bulkInfo.value = updates.length + '件を読み取りました。数値を確認してから保存してください。'
}
function resetBulkRows(){
  if (bulkBusy.value || saving.value) return
  bulkRows.value=holdingsData.value.map(h=>({
    fundCode:h.fund_code,accountType:h.account_type,fundName:h.fund_name,
    units:Number(h.units),acquisitionCost:Number(h.acquisition_cost),
    expectedUnits:Number(h.units),expectedAcquisitionCost:Number(h.acquisition_cost)
  }))
  bulkWarning.value=''
}
async function readFundDetailImages(event) {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  if (!files.length || bulkBusy.value || saving.value) return
  bulkBusy.value = true
  bulkWarning.value = ''
  bulkInfo.value = '銘柄詳細を確認中…'
  const problems = []
  let accepted = 0
  try {
    for (const file of files) {
      try {
        let recognized = ''
        if (useAi.value) {
          await refreshSharedQuota()
          if (aiExhausted.value) throw Error('本日のAI利用枠がありません。端末内OCRか手入力をご利用ください')
          const image = file.size <= 4*1024*1024 && ['image/png','image/jpeg','image/webp'].includes(file.type)
            ? file : await compressReceiptImage(file,1600,1300*1024)
          const form = new FormData()
          form.append('image',image,image.type==='image/jpeg'?'fund.jpg':'fund.webp')
          form.append('mode','portfolio-detail')
          const result = await props.api('ai-ocr',{method:'POST',body:form})
          recognized = String(result?.text || '')
        } else {
          recognized = await ocrImage(file)
        }
        if (!recognized.trim()) throw Error('文字を読み取れませんでした')
        const parsed = parseSbiFundDetailText(recognized,holdingsData.value)
        if (parsed.error) throw Error(parsed.error)
        const merged = applySbiFundDetailUpdates(bulkRows.value,parsed.updates,importedScreenshotKeys.value)
        if (merged.error) throw Error(merged.error)
        bulkRows.value = merged.rows
        importedScreenshotKeys.value = merged.importedKeys
        accepted++
      } catch(e) {
        problems.push(file.name + '：' + (e?.message || '読み取り失敗'))
      }
    }
    bulkInfo.value = accepted
      ? scannedFundCount.value + '銘柄を読み取りました。変更内容を確認して更新してください。'
      : '読み取り結果を確認してください。'
    bulkWarning.value = problems.slice(0,5).join(' / ')
  } finally {
    await refreshSharedQuota()
    bulkBusy.value = false
  }
}
function clearFundDetailImports() {
  if (bulkBusy.value || saving.value) return
  importedScreenshotKeys.value = []
  resetBulkRows()
  bulkInfo.value = '読み取り結果をクリアしました'
}

async function saveBulk(){
  if (saving.value || bulkBusy.value || !bulkChanged.value.length) return
  const changes = bulkChanged.value
  if (changes.some(h=>![h.units,h.acquisitionCost].every(v=>Number.isSafeInteger(Number(v)) && Number(v)>=0 && Number(v)<=1000000000000))) {
    error.value='保有口数と取得金額を確認してください'
    return
  }
  if(!confirm(changes.length+'件の保有口数・取得金額を更新します。SBIの最新情報と一致していますか？'))return
  saving.value=true
  error.value=''
  try {
    await props.api('investment-portfolio/holdings-bulk',{
      method:'PUT',body:JSON.stringify({holdings:changes.map(h=>({
        fundCode:h.fundCode,accountType:h.accountType,
        units:Number(h.units),acquisitionCost:Number(h.acquisitionCost),
        expectedUnits:h.expectedUnits,expectedAcquisitionCost:h.expectedAcquisitionCost
      }))})
    })
    await load()
    editing.value=''
    notice.value=changes.length+'件の保有情報を更新しました'
  }catch(e){
    error.value=e.message
    bulkInfo.value=e.message
  }finally{saving.value=false}
}
function closeEditor() {
  if(saving.value || bulkBusy.value)return
  editing.value=''
  editingTransfer.value=null
  purposeEntryId.value=null
}
// Closing any SBI bottom sheet (successful Save, Cancel, X, backdrop or
// Escape) discards its temporary editor. Failed saves leave it open.
watch([editing,editingTransfer,purposeEntryId],([mode,transfer,purpose])=>{
  if(mode || transfer!==null || purpose!==null)return
  existingIdentity.value=false
  plan.value=emptyPlan()
  holding.value=emptyHolding()
  price.value=emptyPrice()
  priceFundName.value=''
  newPurchaseMonth.value=''
  chosenPurpose.value='monthly'
  activity.value=emptyActivity()
  bulkRows.value=[]
  bulkText.value=''
  importedScreenshotKeys.value=[]
  bulkWarning.value=''
  bulkInfo.value=''
  error.value=''
},{flush:'sync'})
function onEditorKeydown(event) { if (event.key === 'Escape' && !document.querySelector('.mobile-choice-backdrop')) closeEditor() }

const availableFunds = computed(() => {
  const items = new Map(knownFunds.map(item => [item.code,item]))
  for(const p of [...(data.value?.plans || []),...(data.value?.holdings || [])]){
    items.set(p.fund_code,{code:p.fund_code,name:p.fund_name,account:p.account_type})
  }
  return [...items.values()]
})
function fillFund(target) {
  const match = availableFunds.value.find(item=>item.code===target.fundCode)
  if(match){target.fundName=match.name; if(editing.value==='plan')target.accountType=match.account}
}
let loadSequence = 0
async function load() {
  const sequence = ++loadSequence
  const targetMonth = month.value
  loading.value = true
  error.value = ''
  // A different month must never briefly show a previous month's reconciliation.
  if (data.value?.month !== targetMonth) { data.value = null; emit('summary',null) }
  try {
    const response = await props.api('investment-portfolio?month=' + targetMonth)
    if (sequence !== loadSequence || targetMonth !== month.value) return
    data.value = response
    emit('summary',{
      month:response.month,
      valuation:response.valuation.value,
      pnl:response.valuation.pnl,
      acquisition:totalAcquisition.value,
      ratio:returnRatio.value,
      fundCount:fundGroups.value.length,
      allocation:allocationRows.value,
      reconciliation:response.reconciliation
    })
  } catch(e) {
    if (sequence !== loadSequence || targetMonth !== month.value) return
    error.value = e.message
    // Keep the current month's successfully loaded values visible if a refresh fails.
    if (data.value?.month !== targetMonth) { data.value = null; emit('summary',null) }
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}
function editPlan(p) {
  if(props.memberMode){
    if(p)props.onMemberEdit?.(p)
    else props.onMemberCreate?.()
    return
  }
  existingIdentity.value = !!p
  error.value = ''
  editing.value = 'plan'
  plan.value = p ? {
    fundCode:p.fund_code,fundName:p.fund_name,accountType:p.account_type,
    monthlyAmount:Number(p.monthly_amount),orderDay:Number(p.order_day),
    enabled:!!p.enabled,effectiveMonth:nextMonth(month.value)
  } : emptyPlan()
}
function editHolding(h) {
  existingIdentity.value = !!h
  error.value = ''
  editing.value = 'holding'
  holding.value = h ? {
    fundCode:h.fund_code,fundName:h.fund_name,accountType:h.account_type,
    units:Number(h.units),acquisitionCost:Number(h.acquisition_cost)
  } : emptyHolding()
}
function editPrice(h) {
  error.value = ''
  editing.value = 'price'
  priceFundName.value = String(h.fund_name || '')
  price.value = {
    fundCode:h.fund_code,
    navPer10000:Number(h.nav_per_10000||0),
    priceDate:h.price_date||today()
  }
}
async function submit(path, body, message) {
  if(props.memberMode&&!['holding','price'].includes(path)){
    error.value='本人の積立設定は「管理 → 積立」で変更してください。計画に管理者承認は不要です';return
  }
  saving.value = true
  notice.value = ''
  try{
    await props.api('investment-portfolio/' + path,{method:'PUT',body:JSON.stringify(body)})
    editing.value=''
    editingTransfer.value=null
    await load()
    notice.value=message
  }catch(e){ error.value = e.message }
  finally{ saving.value=false }
}
async function submitTransfer() {
  await submit('transfer-month',{entryId:Number(editingTransfer.value),purchaseMonth:newPurchaseMonth.value},'対象月を更新しました')
}
function openActivity(purpose='purchase') {
  error.value=''
  activity.value=emptyActivity(purpose)
  editing.value='activity'
}
async function submitActivity(){
  if(saving.value)return
  saving.value=true
  error.value=''
  const draft=activity.value
  if(!draft.clientRequestId)draft.clientRequestId=crypto.randomUUID()
  try{
    await props.api('investment-portfolio/activity',{method:'POST',body:JSON.stringify({
      ...draft,amount:Number(draft.amount)
    })})
    editing.value=''
    const targetMonth=draft.effectiveDate.slice(0,7)
    month.value=targetMonth
    await load()
    notice.value='買付を記録しました'
  }catch(e){error.value=e.message}
  finally{saving.value=false}
}
function editPurpose(t) {
  error.value=''
  purposeEntryId.value=t.id
  chosenPurpose.value=t.kind
}
async function savePurpose(){
  if(purposeEntryId.value===null)return
  saving.value=true
  error.value=''
  try {
    await props.api('investment-portfolio/transfer-purpose',{
      method:'PUT',body:JSON.stringify({entryId:Number(purposeEntryId.value),purpose:chosenPurpose.value})
    })
    purposeEntryId.value=null
    await load()
    notice.value='投資の用途を更新しました'
  }catch(e){error.value=e.message}
  finally{saving.value=false}
}
// Refresh after existing due-transfer processing completes, so the asset
// reconciliation cannot be stale if it raced the automatic due-date update.
watch(() => props.transferLoading, (busy, previous) => { if (previous && !busy) void load() })
watch(() => props.refreshKey, (value,previous) => { if (value !== previous) void load() })
const statusTimers = new Map()
for (const status of [error, notice, bulkInfo, bulkWarning]) {
  watch(status, value => {
    if (!value) return
    if (statusTimers.has(status)) clearTimeout(statusTimers.get(status))
    notify(value, status === error || status === bulkWarning ? 'error' : undefined)
    statusTimers.set(status, setTimeout(() => {
      if (status.value === value) status.value = ''
      statusTimers.delete(status)
    }, NOTIFICATION_DURATION))
  })
}
onMounted(() => { window.addEventListener('keydown',onEditorKeydown); void load() })
onUnmounted(() => { if(checkTimer!==null)clearTimeout(checkTimer); for (const timer of statusTimers.values()) clearTimeout(timer); statusTimers.clear(); window.removeEventListener('keydown',onEditorKeydown) })
</script>

<template>
  <div class="sbi-portfolio">
    <div v-if="activeView!=='wallets'" class="sbi-toolbar">
      <div class="sbi-provider"><span class="sbi-provider-dot" aria-hidden="true"></span><span>SBI証券</span></div>
      <div class="sbi-toolbar-actions">
        <label v-if="activeView==='plans'" class="sbi-month-label"><span class="sr-only">積立・振替の対象月</span><input v-model="month" type="month" aria-label="積立・振替の対象月" @change="load" /></label>
        <button v-if="activeView!=='plans'" type="button" class="sbi-icon-button" @click="load" :disabled="loading" aria-label="残高・積立を更新" title="更新">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14-5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14 5l2-2"/><path d="M20 20v-4h-4"/></svg>
        </button>
      </div>
    </div>
    <p v-if="loading && !data" class="sbi-loading" role="status">残高・積立を読み込み中…</p>

    <p v-if="error && /投資テーブルの移行が未実施/.test(error)" class="sbi-hint">投資データを確認してください。既存の家計簿は変更されません。</p>

    <div v-show="activeView==='funds'" class="sbi-view-panel">
    <template v-if="data">

      <details class="panel sbi-card sbi-holdings sbi-holdings-redesign" open>
        <summary class="sbi-disclosure-summary">
          <span class="sbi-fund-section-title"><strong>投資信託の保有</strong><small>{{fundGroups.length}}銘柄 · SBI証券</small></span>
          <span class="sbi-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div class="sbi-section-body">
          <div class="sbi-inline-action sbi-holding-toolbar">
            <button v-if="holdingsData.length" type="button" class="sbi-bulk-primary" @click="openBulk">
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10"/><path d="M6 20h12M12 11v7m-3-3 3 3 3-3"/><circle cx="16.5" cy="8.5" r="1.5"/></svg>
              <span>画像から保有を更新</span>
            </button>
            <button type="button" class="sbi-text-action sbi-add-holding" @click="editHolding(null)">＋ 追加</button>
          </div>
          <p v-if="!fundGroups.length" class="sbi-empty">保有銘柄はまだありません</p>
          <div class="sbi-funds-list">
            <article v-for="(fund,index) in visibleHoldings" :key="fund.fund_code" class="sbi-holding-row sbi-fund-tile">
              <div class="sbi-holding-top">
                <span class="sbi-fund-dot" :style="{background:allocationColors[index % allocationColors.length]}" aria-hidden="true"></span>
                <div class="sbi-holding-name">
                  <strong :title="fund.fund_name">{{shortFundName(fund)}}</strong>
                  <small>{{accountSummary(fund)}} · {{fund.fund_code}}</small>
                </div>
                <div class="sbi-holding-value">
                  <strong>{{fund.market_value === null ? '—' : yen(fund.market_value)}}</strong>
                  <small v-if="fund.pnl !== null" :class="fund.pnl >= 0 ? 'sbi-positive' : 'sbi-negative'">{{signYen(fund.pnl)}}</small>
                </div>
              </div>
              <div class="sbi-holding-footer">
                <div class="sbi-fund-meta">
                  <span class="sbi-nav-status" :class="'sbi-nav-'+navMode(fund.fund_code)">{{navModeLabel(fund.fund_code)}}</span>
                  <small v-if="fund.price_date">{{sourceLabel(fund.source)}} · {{fund.price_date.slice(5).replace('-','/')}}</small>
                </div>
                <div class="sbi-holding-commands">
                  <button type="button" class="sbi-holding-action" :aria-expanded="expandedHolding===fund.fund_code"
                    :aria-controls="'sbi-fund-detail-'+fund.fund_code" :aria-label="shortFundName(fund)+'の口座別詳細を表示'"
                    @click="toggleHoldingDetail(fund)">口座別 <span class="sbi-detail-chevron" aria-hidden="true">{{expandedHolding===fund.fund_code?'⌃':'⌄'}}</span></button>
                </div>
              </div>
              <div v-if="expandedHolding===fund.fund_code" :id="'sbi-fund-detail-'+fund.fund_code" class="sbi-holding-expanded">
                <div v-for="h in fund.accounts" :key="holdingKey(h)" class="sbi-account-row">
                  <div class="sbi-account-head">
                    <strong>{{accountLabel(h.account_type)}}</strong>
                    <div class="sbi-account-value">
                      <strong>{{h.market_value === null ? '—' : yen(h.market_value)}}</strong>
                      <small v-if="h.pnl !== null" :class="h.pnl >= 0 ? 'sbi-positive' : 'sbi-negative'">{{signYen(h.pnl)}}</small>
                    </div>
                  </div>
                  <div class="sbi-account-foot">
                    <span>{{Number(h.units).toLocaleString('ja-JP')}}口 · 取得 {{yen(h.acquisition_cost)}}</span>
                    <button type="button" class="sbi-account-edit" :aria-label="shortFundName(fund)+' '+accountLabel(h.account_type)+'の保有を編集'" @click="editHolding(h)">編集</button>
                  </div>
                </div>
                <div class="sbi-fund-price-line">
                  <div class="sbi-fund-price-top">
                    <div class="sbi-fund-price-meta">
                      <span>基準価額 {{fund.nav_per_10000 ? yen(fund.nav_per_10000) : '未設定'}} · {{sourceLabel(fund.source)}}</span>
                      <span v-if="fund.price_date">{{fund.source==='sbi_screenshot'?'確認日':'基準日'}} {{fund.price_date}}</span>
                    </div>
                    <button type="button" class="sbi-row-edit" @click="editPrice(fund)">基準価額を変更</button>
                  </div>
                  <div v-if="shouldShowNavReferences(fund.fund_code)" class="sbi-nav-links" aria-label="基準価額の参照先">
                    <a v-for="refLink in navReferences(fund.fund_code,fund.fund_name)" :key="refLink.url" :href="refLink.url" target="_blank" rel="noopener noreferrer" :title="refLink.label" :aria-label="refLink.label+'を開く'">{{navLinkLabel(refLink)}} <span aria-hidden="true">↗</span></a>
                  </div>
                </div>
              </div>
            </article>
          </div>
          <button v-if="fundGroups.length>2" type="button" class="sbi-show-more" :aria-expanded="showAllHoldings"
            @click="showAllHoldings=!showAllHoldings">{{showAllHoldings?'閉じる':'あと'+(fundGroups.length-2)+'銘柄を表示'}}</button>
        </div>
      </details>

      <slot name="after-holdings" />
      <details class="panel sbi-card sbi-investment-activity" open>
        <summary class="sbi-disclosure-summary">
          <span class="sbi-manage-title"><strong>買付履歴</strong><small>追加買付・ポイント買付</small></span>
          <span class="sbi-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div class="sbi-section-body sbi-activity-body">
          <div class="sbi-activity-actions">
            <button v-if="!memberMode" type="button" class="sbi-activity-main" @click="openActivity('purchase')">＋ 買付を記録</button>
            <a class="sbi-activity-external" href="https://www.sbisec.co.jp/" target="_blank" rel="noopener noreferrer" aria-label="SBI証券の公式サイトで買付を操作">SBIで買付 ↗</a>
          </div>
          
          <div class="sbi-activity-month">
            <span>対象月</span>
            <label class="sbi-activity-month-picker">
              <span aria-hidden="true">{{activityMonthLabel}}</span>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
              <input v-model="month" type="month" aria-label="買付履歴の対象月" @change="load" />
            </label>
          </div>
          <div v-if="!investmentActivities.length" class="sbi-empty">この月の買付履歴はありません</div>
          <div v-for="t in (showAllActivity ? investmentActivities : investmentActivities.slice(0,5))" :key="'activity-'+t.id" class="sbi-activity-row">
            <div class="sbi-row-main">
              <strong>{{purposeLabel(t.kind)}}</strong>
              <small>{{t.transfer_date||t.date}} · {{Number(t.transfer_applied)===1?'帳簿反映済み':'期日待ち'}}</small>
              <small v-if="t.merchant && t.kind==='purchase'">{{t.merchant}}</small>
              <small v-if="t.payment_source && t.kind!=='point'">{{t.payment_source}}</small>
            </div>
            <div class="sbi-activity-side">
              <strong>{{yen(t.amount)}}</strong>
              <button v-if="!memberMode&&t.kind!=='point'" type="button" class="sbi-row-edit" @click="editPurpose(t)">区分変更</button>
            </div>
          </div>
          <button v-if="investmentActivities.length>5" type="button" class="sbi-show-more" :aria-expanded="showAllActivity" @click="showAllActivity=!showAllActivity">{{showAllActivity?'閉じる':'あと'+(investmentActivities.length-5)+'件を表示'}}</button>
          <details class="sbi-footnote"><summary>記録について</summary><p>買付・振替の記録は帳簿用です。証券会社での注文・約定や保有口数の更新は行いません。クレジットカードの支払元はカード請求の再計算対象です。</p></details>
        </div>
      </details>
    </template>
    </div>

    <div v-show="activeView==='wallets'" class="sbi-view-panel">
      <slot name="before-holdings" />
    </div>

    <div v-show="activeView==='plans'" class="sbi-view-panel">
    <template v-if="data">
      <details class="panel sbi-card sbi-investment-manage" open>
        <summary class="sbi-disclosure-summary">
          <span class="sbi-manage-title"><strong>毎月の積立</strong><small>{{yen(data.reconciliation.monthly_amount)}} / 月 · {{data.plans.filter(p=>p.enabled).length}}件</small></span>
          <span class="sbi-manage-link">設定</span>
          <span class="sbi-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div class="sbi-section-body sbi-management-body">
          
          <div class="sbi-month-pulse">
            <div><span>積立予定</span><strong>{{yen(data.reconciliation.monthly_amount)}}</strong></div>
            <div><span>{{memberMode?'内部入帳確認':'振替登録済み'}}</span><strong>{{data.reconciliation.registered===null?'未確認':yen(data.reconciliation.registered)}}</strong></div>
          </div>
          <div v-if="!memberMode&&data.reconciliation.registered!==null" class="sbi-progress" role="progressbar" aria-label="積立予定に対する振替登録済みの割合" :aria-valuemax="Math.max(1,data.reconciliation.monthly_amount)" :aria-valuenow="Math.max(0,Math.min(data.reconciliation.monthly_amount,data.reconciliation.registered))">
            <span :style="{width:Math.min(100,100*data.reconciliation.registered/Math.max(1,data.reconciliation.monthly_amount))+'%'}"></span>
          </div>
          <div v-if="!memberMode" class="sbi-reconcile-state">
            <span v-if="data.reconciliation.planned_difference === 0 && data.reconciliation.monthly_amount > 0" class="sbi-positive">登録完了</span>
            <span v-else-if="data.reconciliation.unregistered > 0" class="sbi-hint">未登録 {{yen(data.reconciliation.unregistered)}}</span>
            <span v-else-if="data.reconciliation.planned_difference > 0" class="sbi-hint">超過登録 {{yen(data.reconciliation.planned_difference)}}</span>
            <span v-if="data.reconciliation.funded">帳簿反映済み {{yen(data.reconciliation.funded)}}</span>
            <span v-if="data.reconciliation.pending">期日待ち {{yen(data.reconciliation.pending)}}</span>
          </div>
           <div class="sbi-manage-subhead">
            <strong>積立設定</strong>
            <div class="sbi-manage-action-links">
              <a class="sbi-text-action" href="https://www.sbisec.co.jp/" target="_blank" rel="noopener noreferrer" aria-label="SBI証券の公式サイトで積立を設定">SBIで設定 ↗</a>
              <button type="button" class="sbi-text-action" @click="editPlan(null)">＋ 追加</button>
            </div>
          </div>
          <p v-if="!data.plans.length" class="sbi-empty">積立設定はまだありません</p>
          <div v-for="p in (showAllPlans ? data.plans : data.plans.slice(0,2))" :key="p.plan_resource_id||p.fund_code+':'+p.account_type" class="sbi-plan-row">
            <div class="sbi-row-main"><strong>{{shortFundName(p)}}</strong><small>{{accountLabel(p.account_type)}} · {{p.order_day}}日</small></div>
            <div class="sbi-plan-side"><strong>{{p.enabled ? yen(p.monthly_amount) : '停止中'}}</strong><button type="button" class="sbi-row-edit" @click="editPlan(p)" :aria-label="shortFundName(p)+'の積立設定を変更'">変更</button></div>
          </div>
          <button v-if="data.plans.length>2" type="button" class="sbi-show-more" :aria-expanded="showAllPlans" @click="showAllPlans=!showAllPlans">{{showAllPlans?'閉じる':'あと'+(data.plans.length-2)+'件を表示'}}</button>

          <details class="sbi-transfer-disclosure">
            <summary class="sbi-transfer-summary">
              <strong>振替記録・対象月</strong>
              <small>{{monthlyTransfers.length}}件</small>
              <span class="sbi-detail-chevron" aria-hidden="true">⌄</span>
            </summary>
            <div class="sbi-transfer-content">
              <p v-if="!monthlyTransfers.length" class="sbi-empty">この月の積立振替はありません</p>
              <div v-for="t in (showAllTransfers ? monthlyTransfers : monthlyTransfers.slice(0,2))" :key="t.id" class="sbi-transfer-row">
                <div class="sbi-row-main"><strong>{{yen(t.amount)}}</strong><small>適用日 {{t.transfer_date || t.date}} · {{Number(t.transfer_applied) === 1 ? '帳簿反映済み' : '期日待ち'}}{{t.is_point_reward ? ' · ポイント還元' : ''}}</small><small v-if="t.transfer_date && t.transfer_date !== t.date">取引日 {{t.date}}</small></div>
                <div class="sbi-transfer-side"><small>{{t.effective_month}} {{t.inferred ? '（推定）' : ''}}</small><button type="button" class="sbi-row-edit" :aria-label="yen(t.amount)+'の対象月を変更'" @click="editingTransfer=t.id;newPurchaseMonth=t.effective_month">月変更</button><button type="button" class="sbi-row-edit" @click="editPurpose(t)">区分変更</button></div>
              </div>
              <button v-if="monthlyTransfers.length>2" type="button" class="sbi-show-more" :aria-expanded="showAllTransfers" @click="showAllTransfers=!showAllTransfers">{{showAllTransfers?'閉じる':'あと'+(monthlyTransfers.length-2)+'件を表示'}}</button>
              <details class="sbi-footnote"><summary>振替の確認について</summary><p>登録済みには期日待ちも含みます。対象月は適用日の月です。ポイント還元は適用日の月で集計します。期日反映は証券口座への入金・買付完了を保証しません。買付月が異なる場合は変更できます。</p></details>
            </div>
          </details>
        </div>
      </details>
    </template>
    </div>
    <div v-if="editing || editingTransfer!==null || purposeEntryId!==null" class="sbi-overlay" @click.self="closeEditor">
      <form v-if="editing==='plan'" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="積立設定の編集" @submit.prevent="submit('plan',{...plan,monthlyAmount:Number(plan.monthlyAmount),orderDay:Number(plan.orderDay)},'積立設定を保存しました')">
        <div class="sbi-line-heading"><h3>積立設定</h3><button type="button" class="sbi-close" :disabled="saving" @click="closeEditor">×</button></div>
        <label>銘柄コード<input v-model.trim="plan.fundCode" maxlength="8" required :disabled="existingIdentity" placeholder="03311187" @input="plan.fundCode=plan.fundCode.toUpperCase();fillFund(plan)"/></label>
        <label>銘柄名<input v-model.trim="plan.fundName" maxlength="120" required /></label>
        <div class="sbi-nav-guidance" role="status">
          <span class="sbi-nav-status" :class="'sbi-nav-'+navMode(plan.fundCode)">{{navModeLabel(plan.fundCode)}}</span>
          <span>{{navModeHelp(plan.fundCode)}}</span>
          <button v-if="navMode(plan.fundCode)==='unknown'" type="button" class="sbi-nav-retry" @click="checkNavSupport(plan.fundCode,true)">再確認</button>
        </div>
        <div v-if="shouldShowNavReferences(plan.fundCode)" class="sbi-nav-links">
          <a v-for="refLink in navReferences(plan.fundCode,plan.fundName)" :key="refLink.url" :href="refLink.url" target="_blank" rel="noopener noreferrer" :title="refLink.label" :aria-label="refLink.label+'を開く'">{{navLinkLabel(refLink)}} <span aria-hidden="true">↗</span></a>
        </div>
        <label>口座区分<MobileChoiceSegments v-model="plan.accountType" :disabled="existingIdentity" label="口座区分"
  :options="[{value:'tsumitate',label:'NISA（つみたて）'},{value:'growth',label:'NISA（成長）'}]" /></label>
        <label>毎月の積立額（円）<input v-model.number="plan.monthlyAmount" type="number" min="0" step="1" required /></label>
        <label>注文希望日<input v-model.number="plan.orderDay" type="number" min="1" max="28" required /></label>
        <label>適用開始月<input v-model="plan.effectiveMonth" type="month" required /></label><p class="sbi-hint">指定月以降に適用</p>
        <label class="sbi-checkbox"><input v-model="plan.enabled" type="checkbox"/>積立中</label>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button class="button-primary" type="submit" :disabled="saving">保存</button></div>
      </form>
      <form v-else-if="editing==='bulk'" class="sbi-dialog sbi-bulk-dialog" role="dialog" aria-modal="true" aria-label="画像から保有を更新" @submit.prevent="saveBulk">
        <div class="sbi-line-heading"><h3>画像から保有を更新</h3><button type="button" class="sbi-close" :disabled="saving || bulkBusy" @click="closeEditor">×</button></div>
        <div class="sbi-bulk-reader">
          <div class="sbi-ai-picker" role="group" aria-label="画像の読み取り方法">
            <span class="sbi-ai-label">読み取り方法</span>
            <div class="sbi-ai-choices">
              <button type="button" :class="{selected:!useAi}" :aria-pressed="!useAi" :disabled="saving || bulkBusy" @click="changeAiMode(false)">端末内</button>
              <button type="button" :class="{selected:useAi}" :aria-pressed="useAi" :disabled="saving || bulkBusy" @click="changeAiMode(true)">AI</button>
            </div>
            <span class="sbi-ai-quota" role="status">{{quota ? '本日のAI残り回数：'+quota.remaining+' / '+quota.limit+'回' : '本日のAI残り回数：確認中'}}</span>
          </div>
          <section class="sbi-detail-import" aria-label="銘柄詳細画像の取り込み">
            <div class="sbi-detail-import-heading">
              <strong>SBIの銘柄詳細を読み取る</strong>
              <small>1銘柄につき1枚 · 複数選択可</small>
            </div>
            <label class="sbi-fund-image-pick" :aria-disabled="saving || bulkBusy || (useAi && aiExhausted)">
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m5 16 5-5 4 4 3-3 2 2"/><path d="M8 7h.01"/></svg>
              <span>{{bulkBusy ? '画像を読み取り中…' : '画像を選ぶ・追加する'}}</span>
              <input type="file" multiple accept="image/*" hidden :disabled="saving || bulkBusy || (useAi && aiExhausted)" @change="readFundDetailImages" />
            </label>
            <div class="sbi-detail-import-meta">
              <span>{{scannedFundCount}} / {{fundGroups.length}} 銘柄確認済み</span>
              <button type="button" class="sbi-import-reset" :disabled="saving || bulkBusy" @click="clearFundDetailImports">クリア</button>
            </div>
            <p class="sbi-detail-help">保有数量・取得金額を読み取り、確認後に更新します。</p>
          </section>
          <details class="sbi-single-import">
            <summary>テキストから読み取る</summary>
          <label>保有画面のテキストを貼り付け
            <textarea v-model="bulkText" rows="3" :disabled="saving || bulkBusy" placeholder="銘柄名 / 保有口数 / 取得金額"></textarea>
          </label>
          <button type="button" class="button-secondary sbi-text-import-button" :disabled="saving || bulkBusy || !bulkText.trim()" @click="applyBulkText">テキストを読み取る</button>
          </details>

        </div>
        <div class="sbi-bulk-heading"><strong>変更内容を確認</strong><span>{{bulkChanged.length}}口座変更</span></div>
        <p v-if="!bulkChanged.length" class="sbi-bulk-idle">変更候補はありません</p>
        <div v-else class="sbi-bulk-rows">
          <section v-for="fund in bulkPreviewGroups" :key="fund.fundCode" class="sbi-bulk-fund-preview">
            <div class="sbi-bulk-fund-title">
              <strong>{{shortFundName({fund_code:fund.fundCode,fund_name:fund.fundName})}}</strong>
              <small>{{fund.accounts.length}}口座</small>
            </div>
            <div v-for="row in fund.accounts" :key="row.fundCode+':'+row.accountType" class="sbi-bulk-row">
              <div class="sbi-bulk-row-name">
                <strong>{{accountLabel(row.accountType)}}</strong>
                <small>変更前 {{row.expectedUnits.toLocaleString('ja-JP')}}口 · {{yen(row.expectedAcquisitionCost)}}</small>
              </div>
              <div class="sbi-bulk-fields">
                <label>保有口数<input v-model.number="row.units" type="number" min="0" step="1" required :disabled="saving || bulkBusy" /></label>
                <label>取得金額（円）<input v-model.number="row.acquisitionCost" type="number" min="0" step="1" required :disabled="saving || bulkBusy" /></label>
              </div>
            </div>
          </section>
        </div>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving || bulkBusy" @click="closeEditor">キャンセル</button><button class="button-primary" type="submit" :disabled="saving || bulkBusy || !bulkChanged.length">{{saving ? '保存中…' : '更新 '+bulkChanged.length+'件'}}</button></div>
      </form>
      <form v-else-if="editing==='holding'" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="保有情報の編集" @submit.prevent="submit('holding',{...holding,units:Number(holding.units),acquisitionCost:Number(holding.acquisitionCost)},'保有情報を更新しました')">
        <div class="sbi-line-heading"><h3>保有口数・取得金額</h3><button type="button" class="sbi-close" :disabled="saving" @click="closeEditor">×</button></div>
        <label>銘柄コード<input v-model.trim="holding.fundCode" maxlength="8" required :disabled="existingIdentity" @input="holding.fundCode=holding.fundCode.toUpperCase();fillFund(holding)" /></label>
        <div class="sbi-nav-guidance" role="status">
          <span class="sbi-nav-status" :class="'sbi-nav-'+navMode(holding.fundCode)">{{navModeLabel(holding.fundCode)}}</span>
          <span>{{navModeHelp(holding.fundCode)}}</span>
          <button v-if="navMode(holding.fundCode)==='unknown'" type="button" class="sbi-nav-retry" @click="checkNavSupport(holding.fundCode,true)">再確認</button>
        </div>
        <label>銘柄名<input v-model.trim="holding.fundName" maxlength="120" required /></label>
        <div v-if="shouldShowNavReferences(holding.fundCode)" class="sbi-nav-links">
          <a v-for="refLink in navReferences(holding.fundCode,holding.fundName)" :key="refLink.url" :href="refLink.url" target="_blank" rel="noopener noreferrer" :title="refLink.label" :aria-label="refLink.label+'を開く'">{{navLinkLabel(refLink)}} <span aria-hidden="true">↗</span></a>
        </div>
        <label>口座区分<MobileChoiceSegments v-model="holding.accountType" :disabled="existingIdentity" label="口座区分"
  :options="[{value:'tsumitate',label:'NISA（つみたて）'},{value:'growth',label:'NISA（成長）'},{value:'combined',label:'NISA（成長＋つみたて 合算）'}]" /></label>
        <label>保有口数<input v-model.number="holding.units" type="number" min="0" step="1" required /></label>
        <label>取得金額（円）<input v-model.number="holding.acquisitionCost" type="number" min="0" step="1" required /></label>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button class="button-primary" type="submit" :disabled="saving">保存</button></div>
      </form>
      <form v-else-if="editing==='price'" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="基準価額の編集" @submit.prevent="submit('price',{...price,navPer10000:Number(price.navPer10000)},'基準価額を更新しました')">
        <div class="sbi-line-heading"><h3>基準価額</h3><button type="button" class="sbi-close" :disabled="saving" @click="closeEditor">×</button></div>
        <p>銘柄コード：{{price.fundCode}}</p>
        <div v-if="shouldShowNavReferences(price.fundCode)" class="sbi-nav-links">
          <a v-for="refLink in navReferences(price.fundCode,priceFundName)" :key="refLink.url" :href="refLink.url" target="_blank" rel="noopener noreferrer" :title="refLink.label" :aria-label="refLink.label+'を開く'">{{navLinkLabel(refLink)}} <span aria-hidden="true">↗</span></a>
        </div>
        <label>基準価額（1万口当たり円）<input v-model.number="price.navPer10000" type="number" min="1" step="1" required /></label>
        <label>基準日<input v-model="price.priceDate" type="date" required /></label>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button class="button-primary" type="submit" :disabled="saving">保存</button></div>
      </form>
      <form v-else-if="editing==='activity'" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="買付の記録" @submit.prevent="submitActivity">
        <div class="sbi-line-heading"><h3>買付を記録</h3><button type="button" class="sbi-close" :disabled="saving" @click="closeEditor">×</button></div>
        <label>金額（円）<input v-model.number="activity.amount" type="number" min="1" max="1000000000" step="1" required /></label>
        <label>取引日（カード利用日・資金移動日）<input v-model="activity.date" type="date" required /></label>
        <label>適用日（この月に表示）<input v-model="activity.effectiveDate" type="date" required /></label>
        <label>支払元（任意）<MobileChoiceSheet v-model="activity.paymentSource" label="支払元" :options="activePaymentOptions" /></label>
        <label v-if="activity.purpose==='purchase'">銘柄名（任意）<input v-model.trim="activity.fundName" type="text" maxlength="120" placeholder="オール・カントリー" /></label>
        <label>メモ（任意）<input v-model.trim="activity.note" maxlength="500" /></label>
        <p class="sbi-activity-notice">帳簿への記録のみ。証券注文は行いません。</p>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button type="submit" class="button-primary" :disabled="saving">保存</button></div>
      </form>
      <form v-else-if="editingTransfer!==null" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="買付月の編集" @submit.prevent="submitTransfer">
        <div class="sbi-line-heading"><h3>振替の買付月</h3><button class="sbi-close" type="button" :disabled="saving" @click="closeEditor">×</button></div>
        <label>対象月<input v-model="newPurchaseMonth" type="month" required /></label>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button type="submit" class="button-primary" :disabled="saving">保存</button></div>
      </form>
      <form v-else-if="purposeEntryId!==null" class="sbi-dialog" role="dialog" aria-modal="true" aria-label="投資の区分変更" @submit.prevent="savePurpose">
        <div class="sbi-line-heading"><h3>投資の区分</h3><button type="button" class="sbi-close" :disabled="saving" @click="closeEditor">×</button></div>
        <label>区分<MobileChoiceSheet v-model="chosenPurpose" label="投資の区分" :options="activityOptions" /></label>
        <p class="sbi-activity-notice">区分を変えても元の記帳は削除されません。</p>
        <div class="sbi-actions"><button type="button" class="button-secondary" :disabled="saving" @click="closeEditor">キャンセル</button><button type="submit" class="button-primary" :disabled="saving">保存</button></div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.sbi-portfolio{display:grid;gap:12px;min-width:0}
.sbi-toolbar,.sbi-toolbar-actions,.sbi-provider,.sbi-line-heading,.sbi-holding-top,.sbi-holding-bottom,.sbi-holding-actions,.sbi-plan-total,.sbi-plan-row,.sbi-transfer-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.sbi-toolbar{min-height:43px;min-width:0}
.sbi-provider{justify-content:flex-start;font-size:12px;font-weight:800;color:var(--muted)}
.sbi-provider-dot,.sbi-fund-dot{width:9px;height:9px;border-radius:50%;background:var(--blue);flex:none}
.sbi-toolbar-actions{gap:7px}
.sbi-period-filter{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 2px 0}
.sbi-period-filter>span{font-size:11px;color:var(--muted);font-weight:750}
.sbi-month-label input{max-width:146px;min-height:42px;padding:8px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);font-size:13px;font-weight:750}
.sbi-icon-button{display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid var(--line);border-radius:13px;background:var(--card);color:var(--blue-dark)}
.sbi-icon-button svg{width:19px;height:19px}.sbi-icon-button:disabled{opacity:.45}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.sbi-hero{padding:19px 18px 15px;border:1px solid color-mix(in srgb,var(--blue) 20%,var(--line));border-radius:22px;background:linear-gradient(145deg,color-mix(in srgb,var(--blue) 13%,var(--card)),var(--card) 67%);min-width:0}
.sbi-hero-head,.sbi-hero-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--muted)}
.sbi-hero-head{font-weight:750}.sbi-hero-head small{font-size:11px}
.sbi-hero-value{font-size:clamp(30px,8vw,40px);letter-spacing:-.045em;font-weight:850;font-variant-numeric:tabular-nums;line-height:1.3;margin:7px 0 9px;overflow-wrap:anywhere}
.sbi-hero-gain{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.sbi-hero-gain strong{font-size:17px;font-variant-numeric:tabular-nums}.sbi-rate{font-weight:750;font-size:12px}
.sbi-gain-plus strong,.sbi-gain-plus .sbi-rate,.sbi-positive{color:#16816b!important}
.sbi-gain-minus strong,.sbi-gain-minus .sbi-rate,.sbi-negative{color:#c44d69!important}
.sbi-allocation{display:flex;width:100%;height:7px;border-radius:99px;overflow:hidden;gap:2px;margin-top:14px;background:var(--line)}
.sbi-allocation span{height:100%;min-width:0}
.sbi-hero-foot{padding-top:13px;margin-top:13px;border-top:1px solid color-mix(in srgb,var(--blue) 13%,var(--line));font-size:11px}
.sbi-hero-foot strong{color:var(--ink);font-size:12px}
.sbi-card{padding:14px 15px;border-radius:18px;min-width:0}
.sbi-line-heading{margin-bottom:10px}.sbi-line-heading h3{font-size:15px;margin:0;font-weight:800}
.sbi-text-action,.sbi-row-edit{border:0;border-radius:10px;background:color-mix(in srgb,var(--blue) 9%,var(--card));color:var(--blue-dark);font-size:12px;font-weight:750;min-height:39px;padding:8px 12px;white-space:nowrap}
.sbi-holding-row,.sbi-plan-row,.sbi-transfer-row{border-top:1px solid var(--line);padding:13px 0;min-width:0}
.sbi-holding-top{align-items:flex-start;justify-content:flex-start;gap:9px}
.sbi-fund-dot{margin-top:6px;width:10px;height:10px}
.sbi-holding-name,.sbi-row-main{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0;flex:1}
.sbi-holding-name strong,.sbi-row-main strong{font-size:13px;line-height:1.45;overflow-wrap:anywhere}
.sbi-holding-name small,.sbi-row-main small,.sbi-row-end small{font-size:10px;color:var(--muted);overflow-wrap:anywhere}
.sbi-holding-value{display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex:none;text-align:right}
.sbi-holding-value strong{font-size:16px;font-weight:850;font-variant-numeric:tabular-nums}
.sbi-holding-value small{font-size:12px;font-weight:750;font-variant-numeric:tabular-nums}
.sbi-holding-bottom{align-items:flex-end;flex-wrap:wrap;margin:9px 0 0 19px}
.sbi-fund-meta{display:flex;align-items:center;gap:4px 9px;flex-wrap:wrap;min-width:0;flex:1;font-size:10px;color:var(--muted)}
.sbi-holding-actions{justify-content:flex-end;flex-wrap:wrap;gap:4px 7px;font-size:10px;color:var(--muted)}
.sbi-nav-source{border-radius:99px;padding:3px 7px;background:var(--paper);font-size:10px;white-space:nowrap}
.sbi-source-auto{background:color-mix(in srgb,var(--teal) 15%,var(--card));color:#16816b}
.sbi-holding-actions small{font-size:10px}
.sbi-action-menu{position:relative}
.sbi-action-menu summary{list-style:none;display:flex;align-items:center;justify-content:center;min-height:40px;min-width:53px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;font-size:12px;font-weight:750;color:var(--blue-dark);cursor:pointer;background:var(--card)}
.sbi-action-menu summary::-webkit-details-marker{display:none}
.sbi-action-list{position:absolute;z-index:5;right:0;top:calc(100% + 5px);min-width:152px;padding:5px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 9px 24px #00000018;display:grid;gap:3px}
.sbi-action-list button{min-height:43px;text-align:left;border:0;border-radius:8px;background:transparent;padding:9px;color:var(--ink);font-size:12px;white-space:nowrap}
.sbi-action-list button:active{background:var(--paper)}
.sbi-plan-total{align-items:flex-end;padding:6px 0 13px}
.sbi-plan-total>div:first-child{display:grid;gap:1px}.sbi-plan-total span{font-size:11px;color:var(--muted)}
.sbi-plan-total strong{font-size:24px;font-variant-numeric:tabular-nums}.sbi-plan-total strong small{font-size:11px;font-weight:600;color:var(--muted)}
.sbi-plan-day{font-size:11px;color:var(--muted)}
.sbi-row-end{display:flex;flex-direction:column;align-items:flex-end;gap:4px;text-align:right;min-width:85px}
.sbi-row-end strong{font-size:14px;font-weight:850;font-variant-numeric:tabular-nums}
.sbi-row-edit{background:transparent;min-height:39px;padding:7px 3px}
.sbi-count{color:var(--muted);font-size:11px}
.sbi-funding-stats{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:11px 0 12px}
.sbi-funding-stats>div{display:grid;gap:4px}.sbi-funding-stats>div span{font-size:11px;color:var(--muted)}
.sbi-funding-stats strong{font-size:19px;font-variant-numeric:tabular-nums}
.sbi-progress{height:8px;background:var(--line);border-radius:99px;overflow:hidden}
.sbi-progress>span{height:100%;display:block;background:var(--blue);border-radius:inherit}
.sbi-reconcile-state{display:flex;justify-content:space-between;gap:7px;flex-wrap:wrap;margin-top:9px;font-size:11px;color:var(--muted)}
.sbi-hint,.sbi-empty,.sbi-loading{font-size:12px;color:var(--muted)}.sbi-empty{text-align:center;padding:15px 6px;margin:0}
.sbi-error,.sbi-success{padding:10px 12px;border-radius:10px;font-size:12px;margin:0}
.sbi-error{background:#fff0f1;color:#9b2938}.sbi-success{background:#e8f7ee;color:#287957}
.sbi-overlay{position:fixed;z-index:60;inset:0;background:#23273588;display:flex;align-items:flex-end;justify-content:center;padding:0}
.sbi-dialog{box-sizing:border-box;display:grid;gap:12px;width:100%;max-width:520px;max-height:calc(92dvh - env(safe-area-inset-bottom, 0px));overflow:auto;overscroll-behavior:contain;padding:18px 18px calc(18px + env(safe-area-inset-bottom, 0px));border-radius:22px 22px 0 0;background:var(--card);color:var(--ink);box-shadow:0 -12px 35px #00000018}
.sbi-dialog label{display:grid;gap:5px;font-size:12px;font-weight:700}
.sbi-dialog label input,.sbi-dialog label select{box-sizing:border-box;width:100%;min-height:44px;background:var(--card);border:1px solid var(--line);border-radius:11px;padding:10px;font-size:16px;color:var(--ink)}
/* iOS Safari month picker keeps an intrinsic minimum size unless both its
   grid label and the internal date-edit box are allowed to shrink. */
.sbi-dialog{min-width:0;max-width:min(100vw,520px);overflow-x:hidden}
.sbi-dialog>label{min-width:0;max-width:100%;width:100%;box-sizing:border-box;overflow:hidden}
.sbi-dialog label input[type=month]{-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;width:100%!important;min-width:0!important;max-width:100%!important;inline-size:100%;min-inline-size:0;max-inline-size:100%;box-sizing:border-box;overflow:hidden;padding-inline:8px!important;text-align:center}
.sbi-dialog label input[type=month]::-webkit-date-and-time-value{display:inline-flex;align-items:center;width:100%;min-width:0;text-align:center}
.sbi-dialog label input[type=month]::-webkit-datetime-edit{min-width:0;max-width:100%;padding:0}
.sbi-dialog label input[type=month]::-webkit-calendar-picker-indicator{flex:none;max-width:24px;margin:0;padding:0}
.sbi-dialog .sbi-checkbox{display:flex;align-items:center;gap:10px}.sbi-dialog .sbi-checkbox input{width:auto;min-height:auto}
.sbi-dialog .sbi-line-heading h3{font-size:17px}
.sbi-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sbi-actions button{min-height:46px}
.sbi-close{border:0;background:transparent;color:var(--muted);font-size:26px;min-width:44px;min-height:44px}
.sbi-portfolio button:focus-visible,.sbi-action-menu summary:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}
@media (min-width:720px){.sbi-overlay{align-items:center;padding:16px}.sbi-dialog{border-radius:20px;max-height:88dvh;padding:22px}.sbi-card{padding:20px}.sbi-hero{padding:22px 24px}}
@media (max-width:370px){.sbi-holding-bottom{margin-left:0}.sbi-holding-actions{width:100%;justify-content:flex-start}.sbi-holding-value strong{font-size:14px}.sbi-plan-day{display:none}.sbi-hero-value{font-size:30px}}

/* The summary area lives on AssetsPage. Keep detail panels short until opened. */
.sbi-portfolio{gap:10px}
.sbi-toolbar{min-height:39px;padding:1px 2px}
.sbi-toolbar-actions{min-width:0}.sbi-month-label{display:block;min-width:0}.sbi-month-label input{width:133px;max-width:100%;min-height:40px}
.sbi-card:has(> .sbi-disclosure-summary){padding:0}
.sbi-disclosure-summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;min-height:56px;padding:12px 14px}
.sbi-disclosure-summary::-webkit-details-marker{display:none}
.sbi-disclosure-summary strong{font-size:15px;flex:1}
.sbi-disclosure-summary small{font-size:11px;color:var(--muted)}
.sbi-chevron{font-size:20px;line-height:1;color:var(--muted);transition:transform .18s}
.sbi-card[open] > .sbi-disclosure-summary .sbi-chevron{transform:rotate(180deg)}
.sbi-disclosure-summary:focus-visible,.sbi-show-more:focus-visible,.sbi-holding-action:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}
.sbi-section-body{padding:0 14px 12px}.sbi-inline-action{display:flex;justify-content:flex-end;padding:0 0 5px}.sbi-inline-action .sbi-text-action{background:var(--paper);min-height:38px;border-radius:10px}
.sbi-inline-action .sbi-text-action{padding:4px 10px;min-height:44px}
.sbi-holding-row,.sbi-plan-row,.sbi-transfer-row{padding:9px 0}
.sbi-holding-top{gap:7px}
.sbi-holding-value strong{font-size:15px}
/* One stable two-row grid per holding. The expanded details live OUTSIDE
   the actions container and can never push 編集 / 詳細 out of alignment. */
.sbi-holding-row{display:grid;gap:5px;min-height:0;margin:0;padding:11px 0 10px;border-top:1px solid var(--line)}
.sbi-holding-top{display:grid;grid-template-columns:10px minmax(0,1fr) minmax(82px,max-content);align-items:start;gap:9px;min-height:0}
.sbi-fund-dot{margin-top:5px}
.sbi-holding-name{min-width:0;gap:3px}
.sbi-holding-name strong{font-size:13px;line-height:1.35}
.sbi-holding-name small{font-size:10px;line-height:1.35}
.sbi-holding-value{min-width:82px;align-items:flex-end;gap:2px}
.sbi-holding-footer{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;margin:0 0 0 19px;min-height:42px;min-width:0}
.sbi-nav-status{display:inline-flex;align-items:center;justify-self:start;border-radius:8px;font-size:10px;font-weight:750;padding:5px 7px;line-height:1.3;white-space:nowrap}
.sbi-nav-auto{color:#16816b;background:color-mix(in srgb,var(--teal) 13%,var(--card))}
.sbi-nav-manual{color:var(--muted);background:var(--paper)}
.sbi-nav-checking,.sbi-nav-unknown,.sbi-nav-invalid{color:var(--muted);background:var(--paper)}
.sbi-holding-commands{display:flex;justify-content:flex-end;align-items:center;gap:6px;min-width:0}
.sbi-holding-commands .sbi-holding-action{display:inline-flex;justify-content:center;align-items:center;gap:5px;min-height:42px;min-width:54px;padding:7px 9px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--blue-dark);font-size:12px;line-height:1.2;font-weight:750;white-space:nowrap}
.sbi-detail-chevron{color:var(--muted);font-size:13px;line-height:1}
.sbi-holding-expanded{display:grid;gap:6px;min-width:0;margin:2px 0 2px 19px;padding:11px;border-radius:11px;background:var(--paper);color:var(--muted);font-size:11px;line-height:1.5}
.sbi-holding-expanded .sbi-row-edit{justify-self:start;min-height:40px;padding:8px 9px;color:var(--blue-dark)}
.sbi-nav-guidance{display:flex;align-items:flex-start;gap:9px;padding:10px;background:var(--paper);border-radius:11px;font-size:11px;line-height:1.5;color:var(--muted)}
.sbi-nav-guidance span:nth-child(2){flex:1;min-width:0}
.sbi-nav-retry{flex:none;align-self:center;padding:7px 8px;min-height:40px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--blue-dark);font-size:11px;font-weight:750}
.sbi-show-more{display:block;margin:2px auto 4px;min-height:44px;padding:7px;border:0;background:transparent;color:var(--blue-dark);font-size:12px;font-weight:750}
.sbi-valuation-details,.sbi-footnote{border-top:1px solid var(--line);margin-top:3px}
.sbi-valuation-details>summary,.sbi-footnote>summary{cursor:pointer;padding:12px 0;min-height:40px;font-size:11px;color:var(--muted);font-weight:750}
.sbi-valuation-details .sbi-hero{margin-bottom:9px;padding:12px;border-radius:14px}
.sbi-valuation-details .sbi-hero-value{font-size:24px}.sbi-valuation-details .sbi-hero-foot{margin-top:7px;padding-top:8px}
.sbi-footnote p{font-size:11px;color:var(--muted);line-height:1.6;margin:0 0 6px}
.sbi-plan-total{padding:3px 0 9px}.sbi-plan-total strong{font-size:18px}
.sbi-funding-stats{margin:4px 0 9px}.sbi-funding-stats strong{font-size:16px}.sbi-progress{height:5px}
@media(max-width:370px){.sbi-month-label input{width:120px;padding:7px 5px;font-size:12px}.sbi-toolbar-actions{gap:4px}.sbi-disclosure-summary{padding:11px 12px}.sbi-section-body{padding:0 12px 10px}}
@media(prefers-reduced-motion:reduce){.sbi-chevron{transition:none}}

.sbi-holding-toolbar{gap:7px;flex-wrap:wrap}
.sbi-bulk-dialog{gap:13px}
.sbi-ai-picker{display:flex;align-items:center;flex-wrap:wrap;gap:7px;padding:7px 0;min-width:0}
.sbi-ai-label{font-size:11px;font-weight:750;color:var(--muted)}
.sbi-ai-choices{display:flex;align-items:center;gap:3px;padding:3px;border:1px solid var(--line);border-radius:10px;background:var(--paper)}
.sbi-ai-choices button{min-height:36px;min-width:52px;padding:6px 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--muted);font-size:11px;font-weight:750;cursor:pointer}
.sbi-ai-choices button.selected{background:var(--card);border-color:color-mix(in srgb,var(--blue) 22%,var(--line));color:var(--blue-dark)}
.sbi-ai-choices button:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}
.sbi-ai-quota{margin-left:auto;font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums}

.sbi-bulk-reader{display:grid;gap:8px}
.sbi-bulk-reader textarea{box-sizing:border-box;width:100%;min-height:74px;resize:vertical;padding:10px;border:1px solid var(--line);border-radius:11px;background:var(--card);color:var(--ink);font-size:13px}
.sbi-bulk-tools{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.sbi-bulk-tools button,.sbi-bulk-upload{box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-height:44px;width:100%;padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--paper);color:var(--blue-dark);font-size:12px;font-weight:750;cursor:pointer}
.sbi-bulk-upload[aria-disabled="true"]{opacity:.55;pointer-events:none}
.sbi-dialog .sbi-bulk-ai{display:flex;align-items:center;gap:8px;font-weight:500;font-size:11px;color:var(--muted)}
.sbi-dialog .sbi-bulk-ai input{width:16px;min-height:16px;height:16px;flex:none}
.sbi-bulk-notice,.sbi-bulk-warning{font-size:11px;line-height:1.5;margin:0;padding:8px 10px;border-radius:8px;background:var(--paper);color:var(--muted)}
.sbi-bulk-warning{color:#9b2938;background:#fff0f1}
.sbi-bulk-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px}
.sbi-bulk-heading span{font-size:11px;color:var(--muted)}
.sbi-bulk-rows{display:grid;gap:0}
.sbi-bulk-row{display:grid;gap:8px;padding:11px 0;border-top:1px solid var(--line)}
.sbi-bulk-row-name{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:5px;min-width:0}
.sbi-bulk-row-name strong{font-size:12px;overflow-wrap:anywhere}
.sbi-bulk-row-name small,.sbi-bulk-diff{font-size:10px;color:var(--muted)}
.sbi-bulk-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px;min-width:0}
.sbi-bulk-fields label{min-width:0;font-size:11px}
.sbi-bulk-fields label input{min-width:0}
.sbi-bulk-diff{color:var(--blue-dark)}

.sbi-single-import>summary{font-size:11px;color:var(--muted);font-weight:700;padding:8px 0;cursor:pointer}
.sbi-single-import[open]{display:grid;gap:8px}

/* Balance screen: make the monthly screenshot update the unmistakable primary action. */
.sbi-holding-toolbar{justify-content:space-between;gap:8px;padding:3px 0 9px}
.sbi-holding-toolbar .sbi-bulk-primary{display:flex;flex:1;align-items:center;justify-content:center;gap:7px;min-width:0;min-height:45px;padding:9px 12px;border:1px solid var(--blue);border-radius:12px;background:var(--blue);color:#fff;font-size:12px;font-weight:800;letter-spacing:-.015em;cursor:pointer}
.sbi-bulk-primary svg{width:18px;height:18px;flex:none}
.sbi-holding-toolbar .sbi-add-holding{flex:none;min-height:45px;padding:8px 12px;border-radius:12px;border:1px solid var(--line);background:var(--paper);font-size:12px}
.sbi-investment-manage .sbi-disclosure-summary{min-height:58px}
.sbi-manage-title{display:grid;gap:3px;flex:1;min-width:0}
.sbi-manage-title strong{font-size:14px}
.sbi-manage-title small{font-size:11px;font-weight:500;color:var(--muted)}
.sbi-manage-link{font-size:11px;font-weight:750;color:var(--blue-dark)}
.sbi-management-body{padding-top:4px}
.sbi-month-pulse{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-bottom:10px}
.sbi-month-pulse>div{display:grid;gap:3px;padding:12px;border-radius:12px;background:var(--paper);min-width:0}
.sbi-month-pulse span{font-size:10px;color:var(--muted)}
.sbi-month-pulse strong{font-size:clamp(15px,4.5vw,19px);font-weight:850;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.sbi-manage-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;margin-top:8px;padding:8px 0 2px;border-top:1px solid var(--line);box-sizing:border-box}
.sbi-manage-subhead>strong{display:flex;align-items:center;min-height:40px;font-size:13px;line-height:1.3}
.sbi-manage-subhead .sbi-text-action{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:6px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);font-size:12px;line-height:1.3}
.sbi-management-body > .sbi-manage-subhead + .sbi-plan-row{border-top:0}
.sbi-transfer-disclosure{min-width:0;margin-top:8px;border-top:1px solid var(--line)}
.sbi-transfer-summary{display:grid;grid-template-columns:minmax(0,1fr) auto 16px;align-items:center;gap:8px;min-height:46px;padding:7px 0;list-style:none;cursor:pointer;box-sizing:border-box}
.sbi-transfer-summary::-webkit-details-marker{display:none}
.sbi-transfer-summary strong{min-width:0;font-size:13px;line-height:1.35}
.sbi-transfer-summary small{font-size:11px;color:var(--muted);line-height:1.35}
.sbi-transfer-summary .sbi-detail-chevron{display:grid;place-items:center;font-size:14px;line-height:1;transition:transform .18s}
.sbi-transfer-disclosure[open] .sbi-transfer-summary .sbi-detail-chevron{transform:rotate(180deg)}
.sbi-transfer-content{min-width:0;border-top:0;padding-top:1px}
.sbi-transfer-content > .sbi-transfer-row:first-of-type{border-top:0}
.sbi-transfer-summary:focus-visible,.sbi-bulk-primary:focus-visible{outline:2px solid var(--blue-dark);outline-offset:3px}
@media(max-width:370px){.sbi-holding-toolbar .sbi-bulk-primary{padding:8px 6px;font-size:11px}.sbi-holding-toolbar .sbi-add-holding{padding:8px;font-size:11px}}
@media(prefers-reduced-motion:reduce){.sbi-transfer-summary .sbi-detail-chevron{transition:none}}
.sbi-view-panel{display:grid;gap:9px;min-width:0}
.sbi-portfolio{gap:8px}
.sbi-view-panel .sbi-disclosure-summary{min-height:48px;padding:10px 13px}
.sbi-view-panel .sbi-section-body{padding-top:0}

/* One compact fund row; expand only the selected NISA account breakdown. */
.sbi-holding-expanded{gap:9px}
.sbi-account-row{display:grid;gap:6px;min-width:0;padding:10px 11px;background:var(--card);border:1px solid var(--line);border-radius:10px}
.sbi-account-head,.sbi-account-foot{display:flex;justify-content:space-between;align-items:center;gap:9px;min-width:0}
.sbi-account-head>strong{font-size:11px;line-height:1.45;color:var(--ink);min-width:0}
.sbi-account-value{display:flex;align-items:baseline;justify-content:flex-end;flex-wrap:wrap;gap:3px 8px;min-width:0;font-variant-numeric:tabular-nums}
.sbi-account-value>strong{font-size:14px;color:var(--ink);white-space:nowrap}
.sbi-account-value>small{font-size:11px;font-weight:750;white-space:nowrap}
.sbi-account-foot{font-size:10px;line-height:1.45}
.sbi-account-foot>span{min-width:0;overflow-wrap:anywhere}
.sbi-account-edit{flex:none;min-width:48px;min-height:40px;padding:7px 9px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--blue-dark);font-size:11px;font-weight:750}
.sbi-fund-price-line{display:grid;gap:7px;min-width:0}
.sbi-fund-price-top{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0}
.sbi-fund-price-meta{display:grid;gap:2px;min-width:0;font-size:11px;line-height:1.5}
.sbi-fund-price-meta span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.sbi-fund-price-line .sbi-row-edit{white-space:nowrap;text-align:center;font-size:11px;min-height:36px;max-width:none}
.sbi-account-edit:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}
@media(max-width:370px){.sbi-account-head{align-items:flex-start}.sbi-account-value{display:grid;gap:2px;text-align:right}.sbi-fund-price-top{gap:5px}.sbi-fund-price-line .sbi-row-edit{font-size:10px;padding-inline:5px}}

/* Management rows: concise two-line mobile layout, with accessible edit targets. */
.sbi-management-body .sbi-plan-row,.sbi-management-body .sbi-transfer-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:7px;min-height:48px;padding:5px 0}
.sbi-management-body .sbi-row-main{gap:1px;min-width:0}
.sbi-management-body .sbi-row-main strong{font-size:12px;line-height:1.3}
.sbi-management-body .sbi-row-main small{font-size:10px;line-height:1.25}
.sbi-plan-side,.sbi-transfer-side{display:flex;align-items:center;justify-content:flex-end;gap:7px;min-width:0}
.sbi-plan-side>strong{font-size:13px;font-weight:850;font-variant-numeric:tabular-nums;white-space:nowrap}
.sbi-transfer-side>small{font-size:10px;color:var(--muted);white-space:nowrap}
.sbi-plan-side .sbi-row-edit,.sbi-transfer-side .sbi-row-edit{min-width:44px;min-height:40px;padding:6px 7px;text-align:center;border:1px solid var(--line);border-radius:9px;font-size:11px;line-height:1.2}
@media(max-width:370px){.sbi-plan-side,.sbi-transfer-side{gap:4px}.sbi-management-body .sbi-plan-row,.sbi-management-body .sbi-transfer-row{gap:5px}.sbi-transfer-side>small{font-size:9px}}

/* Rebuilt holdings: four comfortably tappable fund tiles with details on demand. */
.sbi-holdings-redesign .sbi-fund-section-title{display:grid;gap:2px;flex:1;min-width:0}
.sbi-holdings-redesign .sbi-fund-section-title strong{font-size:15px}
.sbi-holdings-redesign .sbi-fund-section-title small{font-weight:500;font-size:10px}
.sbi-holdings-redesign .sbi-holding-toolbar{padding:4px 0 11px}
.sbi-holdings-redesign .sbi-holding-toolbar .sbi-bulk-primary{background:var(--blue);border-color:var(--blue);border-radius:12px;min-height:46px}
.sbi-funds-list{display:grid;gap:7px}
.sbi-holdings-redesign .sbi-fund-tile{padding:11px;border:1px solid var(--line);border-radius:13px;background:var(--card);gap:7px}
.sbi-holdings-redesign .sbi-holding-top{grid-template-columns:9px minmax(0,1fr) minmax(76px,max-content);gap:8px}
.sbi-holdings-redesign .sbi-fund-dot{width:8px;height:8px;margin-top:6px}
.sbi-holdings-redesign .sbi-holding-name{gap:3px}
.sbi-holdings-redesign .sbi-holding-name strong{font-size:13px;line-height:1.35;overflow-wrap:anywhere}
.sbi-holdings-redesign .sbi-holding-name small{font-size:10px;line-height:1.25;color:var(--muted)}
.sbi-holdings-redesign .sbi-holding-value strong{font-size:15px;white-space:nowrap}
.sbi-holdings-redesign .sbi-holding-value small{font-size:11px;white-space:nowrap}
.sbi-holdings-redesign .sbi-holding-footer{margin-left:17px;min-height:34px}
.sbi-holdings-redesign .sbi-fund-meta{align-items:center;flex-wrap:wrap;gap:4px 6px;min-width:0}
.sbi-holdings-redesign .sbi-fund-meta small{font-size:9px;line-height:1.3;color:var(--muted)}
.sbi-holdings-redesign .sbi-nav-status{font-size:9px;padding:4px 6px}
.sbi-holdings-redesign .sbi-holding-action{min-height:38px;min-width:56px;font-size:11px;border-radius:9px}
.sbi-holdings-redesign .sbi-holding-expanded{margin:0;padding:10px;border-radius:10px;gap:7px}
.sbi-holdings-redesign .sbi-account-row{background:var(--card)}
@media(max-width:370px){
 .sbi-holdings-redesign .sbi-fund-tile{padding:9px}
 .sbi-holdings-redesign .sbi-holding-top{grid-template-columns:8px minmax(0,1fr) minmax(68px,max-content);gap:6px}
 .sbi-holdings-redesign .sbi-holding-value strong{font-size:13px}
 .sbi-holdings-redesign .sbi-holding-name strong{font-size:12px}
}
/* SBI details: one image per fund, many image selections, one final confirmation. */
.sbi-detail-import{display:grid;gap:9px;padding:12px;border:1px solid color-mix(in srgb,var(--blue) 19%,var(--line));background:var(--paper);border-radius:14px}
.sbi-detail-import-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px}
.sbi-detail-import-heading strong{font-size:12px}
.sbi-detail-import-heading small,.sbi-detail-import-meta,.sbi-detail-help{font-size:10px;color:var(--muted)}
.sbi-fund-image-pick{display:flex!important;flex-direction:row!important;align-items:center;justify-content:center;gap:9px;min-height:56px;padding:12px;border-radius:12px;background:var(--blue);color:white!important;font-weight:800!important;font-size:13px!important;cursor:pointer}
.sbi-fund-image-pick[aria-disabled="true"]{opacity:.5;pointer-events:none}
.sbi-fund-image-pick svg{width:21px;height:21px;flex:none}
.sbi-detail-import-meta{display:flex;align-items:center;justify-content:space-between}
.sbi-detail-help{margin:0;line-height:1.5}
.sbi-bulk-idle{margin:0;color:var(--muted);font-size:11px}
.sbi-bulk-rows{display:grid;gap:9px}
.sbi-bulk-fund-preview{display:grid;gap:6px;padding:10px;border:1px solid var(--line);border-radius:12px;background:var(--paper)}
.sbi-bulk-fund-title{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.sbi-bulk-fund-title strong{font-size:12px}
.sbi-bulk-fund-title small{font-size:10px;color:var(--muted)}
.sbi-bulk-fund-preview .sbi-bulk-row{padding:7px 0 0;gap:5px}
.sbi-bulk-fund-preview .sbi-bulk-row-name strong{font-size:11px}
.sbi-bulk-fund-preview .sbi-bulk-row-name small{font-size:10px}
.sbi-bulk-dialog .sbi-actions{position:sticky;bottom:calc(-18px - env(safe-area-inset-bottom,0px));padding:10px 0 calc(8px + env(safe-area-inset-bottom,0px));background:var(--card);z-index:2}
.sbi-import-reset{border:0;background:none;color:var(--blue-dark);font-weight:700;min-height:36px;padding:4px;font-size:11px}
.sbi-text-import-button{min-height:44px;width:100%;font-size:12px}

.sbi-nav-links{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;line-height:1.4;min-width:0}
.sbi-nav-links a{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:5px 10px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--blue-dark);font-size:11px;font-weight:700;text-decoration:none;white-space:nowrap}
.sbi-nav-links a:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}
.sbi-nav-links a span{font-size:10px;opacity:.75}
.sbi-manage-action-links{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;min-width:0}
.sbi-manage-action-links a.sbi-text-action{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:6px 9px;border-radius:9px;border:1px solid var(--line);background:var(--paper);color:var(--blue-dark);text-decoration:none;white-space:nowrap;font-size:11px;font-weight:750}
.sbi-manage-action-links button{white-space:nowrap}
.sbi-activity-body{display:grid;grid-template-columns:minmax(0,1fr);gap:9px;min-width:0;max-width:100%;box-sizing:border-box}
.sbi-activity-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.sbi-activity-actions button,.sbi-activity-actions a{display:flex;align-items:center;justify-content:center;min-width:0;min-height:44px;padding:8px;border-radius:11px;font-size:12px;font-weight:750;text-align:center;text-decoration:none;box-sizing:border-box}
.sbi-activity-main{background:var(--blue);color:#fff;border:1px solid var(--blue)}
.sbi-activity-secondary,.sbi-activity-external{background:var(--paper);color:var(--blue-dark);border:1px solid var(--line)}
.sbi-activity-external{grid-column:auto}
.sbi-activity-month{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:center;gap:9px;min-width:0;color:var(--muted);font-size:11px;font-weight:700}
.sbi-activity-month>span{white-space:nowrap}
/* Draw the field's border on the grid-constrained label, not on iOS's
   native month control (whose intrinsic sizing can exceed its grid cell).
   The native control remains the only focusable and interactive element. */
.sbi-activity-month-picker{position:relative;display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;max-width:100%;min-height:44px;box-sizing:border-box;padding:0 10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);overflow:hidden;cursor:pointer}
.sbi-activity-month-picker>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:16px;font-weight:750}
.sbi-activity-month-picker>svg{flex:none;width:16px;height:16px;color:var(--muted)}
.sbi-activity-month-picker:focus-within{outline:2px solid var(--blue-dark);outline-offset:-2px}
.sbi-activity-month-picker input{position:absolute;inset:0;opacity:0;width:100%!important;min-width:0!important;max-width:100%!important;height:100%;min-height:44px;box-sizing:border-box;margin:0!important;padding:0!important;border:0!important;font-size:16px;cursor:pointer}
.sbi-activity-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;padding:9px 0;border-top:1px solid var(--line)}
.sbi-activity-row .sbi-row-main{display:grid;gap:2px;min-width:0}
.sbi-activity-row .sbi-row-main strong{font-size:12px}
.sbi-activity-row .sbi-row-main small{color:var(--muted);font-size:10px;overflow-wrap:anywhere}
.sbi-activity-side{display:grid;justify-items:end;gap:4px}
.sbi-activity-side strong{font-size:14px;font-variant-numeric:tabular-nums}
.sbi-activity-side .sbi-row-edit{min-width:52px;padding:5px;border:1px solid var(--line);border-radius:9px;font-size:11px}
.sbi-activity-notice{font-size:11px;line-height:1.45;color:var(--muted);margin:0}
.sbi-transfer-side{flex-wrap:wrap}
@media(min-width:650px){.sbi-activity-actions{grid-template-columns:repeat(2,minmax(0,1fr))}.sbi-activity-external{grid-column:auto}}
</style>
