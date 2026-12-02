<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick, provide } from 'vue'
import { parseRepeatedExpense } from './natural-repeat.js'
import { parseNamedExpenseBlocks } from './named-expense.js'
import puppyWorried from './assets/puppy-worried.gif'
import puppyCrying from './assets/puppy-crying.jpg'
import { groupAnnualEntries } from './detail-pagination.js'
import { japanTodayKey, spendingAveragesByDayType, spendingAverageOnExpenseDays } from './spending-day-type.js'
import { annualExpenseAverageByRecordedMonth } from './annual-monthly-average.js'
import { highestSpendingRatioMonth } from './stats-ratio-peak.js'
import { countThroughEditedDay } from './ledger-day-focus.js'
import {sharedEntryFromEditor,sameSharedEditValues,sharedEditConfirmed,sharedDeleteConfirmed,isAnotherMembersPayment} from './shared-ledger-edit.js'
import {ledgerTransferTargetLabel,ledgerTransferSourceLabel} from './ledger-payment-label.js'
import { isCardBilledEntry, cardBilledAmount } from './card-billing.js'
import { ledgerEntryAmount, ledgerEntriesTotal, formatLedgerTotal } from './ledger-totals.js'
import { normalizedDraftType, editedEntryMonth } from './entry-type.js'
import { classify, parseReceipt, parseEntries, ocrImage } from './parse.js'
import { localHHMM } from './entry-time.js'
import { compressReceiptImage } from './receipt-image.js'
import LedgerPage from './pages/LedgerPage.vue'
import GlobalToast from './GlobalToast.vue'
import { notify, clearNotification } from './notifications.js'
import StatisticsPage from './pages/StatisticsPage.vue'
import AssetsPage from './pages/AssetsPage.vue'
import ManagementPage from './pages/ManagementPage.vue'
import TransactionForm from './TransactionForm.vue'
import { paymentForDraft } from './payment-rules.js'
import { selectedImportCard } from './import-payment-scope.js'
import { detectRegisteredReceiptPayment } from './receipt-payment.js'
import { prepaidTarget } from './prepaid-card.js'
import { recognizeAssetTransfer } from './transfer-recognition.js'
import { detectIcHistoryContext } from './transport-history.js'
import { monthLedgerMatchesStats } from './month-ledger-consistency.js'
import { matchesPrepaidHistoryEntry, matchedUnassignedPointIncomeIds } from './prepaid-history.js'
import { ICON_LIBRARY } from './icon-library.js'
import { sortOtherLast } from './category-sort.js'
import MobileChoiceSheet from './MobileChoiceSheet.vue'
import MobileLoginSheet from './MobileLoginSheet.vue'
import FamilyFinanceAccess from './FamilyFinanceAccess.vue'
import FamilyAccountMenu from './FamilyAccountMenu.vue'
import FamilyMemberWorkspace from './FamilyMemberWorkspace.vue'
import OriginalKakeiboPages from './OriginalKakeiboPages.vue'
import EntryInputPage from './EntryInputPage.vue'
import BottomNavigation from './BottomNavigation.vue'
import MobileChoiceSegments from './MobileChoiceSegments.vue'
import { matchesPaymentStatMethod } from './payment-stat-group.js'
import { sundayFirstOffset, startOfSundayWeek } from './calendar-week.js'
import { peakTransferDates } from './calendar-transfer-peaks.js'
import { getReceiptImage, deleteReceiptImage, cleanupReceiptImages, listReceiptImageIds } from './receipt-store.js'
import { uploadR2Receipt, getR2Receipt, getR2ReceiptVersion, deleteR2Receipt, listR2ReceiptsByIds } from './receipt-cloud.js'
import { migrateLegacyReceipts } from './receipt-migration.js'
import { readDeviceDraft, writeDeviceDraft } from './draft-store.js'
import { persistFinancialDraftBeforePost } from './draft-submit.js'
import { readPendingReceiptMarkers, markPendingReceipt, clearPendingReceipt } from './pending-receipts.js'

const tab = ref('add')
// Route the wallet's add-card action to the actual Cards subtab, even when
// the ManagementPage instance remembers the previous subtab.
const cardSettingsRequest = ref(0)
function openCardSettingsFromWallet(){cardSettingsRequest.value++;tab.value='finance'}
// Show a bundled vector dog if the LINE sticker CDN is offline or blocked.
const statsPeriod = ref('month')
// The four original IDs are permanent: saved device preferences must still work.
const themes = [
  { id: 'pink', label: 'ピンク', color: '#d96f91' },
  { id: 'blue', label: 'ブルー', color: '#78a9d6' },
  { id: 'yellow', label: 'イエロー', color: '#d9b957' },
  { id: 'green', label: 'グリーン', color: '#78ad91' },
  { id: 'lavender', label: 'ラベンダー', color: '#b697d1' },
  // Keep legacy IDs so existing device preferences still resolve.
  { id: 'peach', label: 'アンバー', color: '#b65c28' },
  { id: 'latte', label: 'ピーコック', color: '#147d82' },
  { id: 'slate', label: 'ネイビー', color: '#263e63' },
]
// Theme is an intentionally device-only preference. Retain the existing key.
const storedTheme = (() => {
  try { return localStorage.getItem('kakeibo-theme') }
  catch { return null }
})()
const theme = ref(themes.some(item => item.id === storedTheme) ? storedTheme : 'pink')
function setTheme(value) {
  if (!themes.some(item => item.id === value)) return
  theme.value = value
  try { localStorage.setItem('kakeibo-theme', value) }
  catch(e) { flash('この端末にテーマを保存できませんでした：' + e.message) }
}
const currentMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
const month = ref(currentMonth())
function resetMonth() { month.value = currentMonth() }
const selectedYear = ref(new Date().getFullYear())
const annualStats = ref(null)
const selectedRatioMonth = ref('')
const rules = ref([]), entries = ref([]), stats = ref(null), categories = ref([])
const input = ref(''), busy = ref(''), msg = ref('')
const ocrEngine = ref(''), ocrWarning = ref('')
const forms = ref([])
// D1 is the only source of payment cards; never re-import old browser storage.
const paymentSources = ref([])
const paymentClosingDays = ref({})
const paymentSourceMeta = ref({})
const prepaidSources = computed(() => paymentSources.value.filter(name=>paymentSourceMeta.value[name]?.source_type==='prepaid'))
const transferDestinations = computed(() => [{value:'spouse',name:'配偶'},...prepaidSources.value.map(name=>({value:prepaidTarget(name),name}))])
const rewardDestinations = computed(() => [
  {value:'sbi',name:'SBI証券（投資信託）'},
  ...prepaidSources.value.map(name => ({value:prepaidTarget(name),name:name+'（プリペイド）'})),
  ...paymentSources.value.filter(name => paymentSourceMeta.value[name]?.source_type==='standard' && !['現金','その他','其他','ポイント還元'].includes(name)).map(name => ({value:'credit:'+name,name:name+'（クレジットカード）'}))
])
async function updatePaymentSources(values) {
  const removed = paymentSources.value.filter(name => !values.includes(name))
  const added = values.filter(name => !paymentSources.value.includes(name))
  try {
    for (const name of added) await api('payment-sources', { method: 'POST', body: JSON.stringify({ name }) })
    for (const name of removed) await api('payment-sources/remove', { method: 'POST', body: JSON.stringify({ name }) })
    await loadPaymentSettings()
  } catch (e) { flash('カード設定の保存に失敗しました：' + e.message); await loadPaymentSettings() }
}
const defaultPaymentSource = ref('')
const merchantPaymentRules = ref([])
const customCategoryRules = ref([])
// Keep pasted-text and image-recognition card choices independent across tab switches.
const importPaymentSource = ref('')
const scanImportPaymentSource = ref('')
const importPaymentOptions = computed(()=>[{value:'',label:'自動判定'},...paymentSources.value.map(source=>({value:source,label:source}))])
let paymentSettingsLoaded = false
let paymentSettingsLoading = null
async function loadPaymentSettings() {
  if (paymentSettingsLoading) return paymentSettingsLoading
  const actor=familyIdentity.value?.user_id
  const generation=ownerBootstrap
  const canCommit=()=>!actor||(
    generation===ownerBootstrap&&familyIdentity.value?.user_id===actor&&!locked.value)
  const loading = (async () => {
    const cards = await api('payment-sources')
    if(!canCommit())return
    // Keep archived cards in metadata for old ledger references and management.
    // Only active cards appear for NEW spending, receipts, top-ups and rewards.
    paymentSources.value = sortOtherLast(cards.filter(x=>!x.is_archived).map(x => x.name))
    // An archived or removed card must not remain locked into a new OCR draft.
    if (importPaymentSource.value && !paymentSources.value.includes(importPaymentSource.value)) importPaymentSource.value = ''
    if (scanImportPaymentSource.value && !paymentSources.value.includes(scanImportPaymentSource.value)) scanImportPaymentSource.value = ''
    paymentSourceMeta.value = Object.fromEntries(cards.map(x => [x.name,x]))
    paymentClosingDays.value = Object.fromEntries(cards.filter(x => x.closing_day !== null && x.closing_day !== undefined).map(x => [x.name, x.closing_day]))
    defaultPaymentSource.value = cards.find(x => x.is_default && !x.is_archived)?.name || ''
    const nextMerchantRules=await api('merchant-payment-rules')
    if(!canCommit())return
    merchantPaymentRules.value=nextMerchantRules
    const nextCategoryRules=await api('custom-rules')
    if(!canCommit())return
    customCategoryRules.value=nextCategoryRules
    paymentSettingsLoaded = true
  })().finally(() => { if(paymentSettingsLoading===loading)paymentSettingsLoading = null })
  paymentSettingsLoading=loading
  return paymentSettingsLoading
}
const suggestedPayment = (merchant, source = '', type = 'expense', imported = '') => paymentForDraft({
  merchant, recognized: source, importSource: imported, rules: merchantPaymentRules.value, registeredSources: paymentSources.value, defaultSource: defaultPaymentSource.value, type
})
function applyMerchantPayment(form) {
  if (form.type !== 'expense' || form.paymentManuallySelected || form.importPaymentLocked) return
  form.paymentSource = suggestedPayment(form.merchant, form.recognizedPayment)
}
function manualPayment(form, value) { form.paymentSource = value; form.paymentManuallySelected = true }
async function refreshMerchantRules() {
  rules.value = await api('rules')
  await loadPaymentSettings()
}
async function setDefaultPaymentSource(name) {
  try {
    await api('payment-sources/default', { method: 'POST', body: JSON.stringify({ name }) })
    await loadPaymentSettings()
  } catch (e) { flash('デフォルト設定に失敗しました：' + e.message) }
}
const pendingReceiptImage = ref(null)
const pendingReceiptFileName = ref('')
const editReceiptImage = ref(null)
const editReceiptFileName = ref('')
const editReceiptVersion = ref(null)
const receiptSaveError = ref('')
// Failed uploads are retained in page memory only. They are never written
// into IndexedDB, sessionStorage, localStorage, or the D1 draft.
const pendingReceiptUploads = ref([])
const pendingReceiptMarkers=ref(readPendingReceiptMarkers())
const receiptRetryBusy = ref(false)
function queueReceiptRetry(entryId,blob,{replace=false,expectedVersion=null,date=''}={}){
  const id=Number(entryId)
  if(!Number.isSafeInteger(id)||id<=0||!blob)return
  pendingReceiptUploads.value=[
    ...pendingReceiptUploads.value.filter(row=>row.entryId!==id),
    {entryId:id,blob,replace,expectedVersion}
  ]
  try{pendingReceiptMarkers.value=markPendingReceipt(id,date)}
  catch{receiptSaveError.value='画像を再送するか、元の写真を保管してください。端末の再添付メモは保存できませんでした。'}
}
function openPendingReceiptMonth(){
  const pending=pendingReceiptMarkers.value[0]
  if(!pending)return
  if(pending.month)month.value=pending.month
  tab.value='list'
  flash('画像の保存が未完了の記録 ID '+pending.id+' を開き、元の写真を再添付してください')
}
async function retryPendingReceipts(){
  if(receiptRetryBusy.value || !pendingReceiptUploads.value.length)return
  receiptRetryBusy.value=true
  const failures=[]
  let restored=0
  for(const item of pendingReceiptUploads.value){
    try{
      await persistReceipt(item.entryId,item.blob,item.replace,item.expectedVersion)
      restored++
    }catch{failures.push(item)}
  }
  pendingReceiptUploads.value=failures
  receiptSaveError.value=failures.length
    ? '画像 '+failures.length+'件をまだ保存できません。元の写真は保管してください。'
    : ''
  flash(failures.length
    ? '画像 '+restored+'件を保存、'+failures.length+'件は未完了です'
    : '保留中のレシート画像を保存しました')
  receiptRetryBusy.value=false
}
async function selectDraftReceipt(event, form) {
  const file = event.target.files?.[0]; event.target.value = ''
  if (!file) return
  try { const blob = await compressReceiptImage(file); form.receiptImage = blob; form.receiptFileName = file.name; receiptSaveError.value = '' }
  catch { receiptSaveError.value = 'レシート画像を準備できませんでした。元の写真を保管してください。' }
}
async function selectEditReceipt(event) {
  const file = event.target.files?.[0]; event.target.value = ''
  if (!file) return
  const id=Number(editingEntry.value?.id)
  try {
    const blob=await compressReceiptImage(file)
    const version=await getR2ReceiptVersion(id)
    if(Number(editingEntry.value?.id)!==id)return
    editReceiptImage.value=blob
    editReceiptVersion.value=version
    editReceiptFileName.value=file.name
    receiptSaveError.value=''
  }catch{
    editReceiptImage.value=null
    editReceiptVersion.value=null
    receiptSaveError.value='画像の更新状態を確認できませんでした。元の写真を保管してください。'
  }
}
async function persistReceipt(id, blob, replace = false, expectedVersion = null) {
  const stillCurrent=ownerRequestScope()
  const assertCurrent=()=>{if(!stillCurrent())throw Error('アカウントの認証が変更されました。元の写真を保管してください')}
  assertCurrent()
  const entryId = Number(id)
  if (!Number.isSafeInteger(entryId) || entryId <= 0) throw new Error('記録IDを確認できません')
  try {
    await uploadR2Receipt(entryId, blob, { replace, expectedVersion })
    assertCurrent()
    // A stale local copy is erased ONLY after the R2 server verifies size and SHA-256.
    try { await deleteReceiptImage(entryId) } catch { /* Retried by migration. */ }
    assertCurrent()
    try{pendingReceiptMarkers.value=clearPendingReceipt(entryId)}catch{}
    pendingReceiptUploads.value=pendingReceiptUploads.value.filter(row=>row.entryId!==entryId)
  } catch (error) {
    // Strict cloud-only policy: NEVER create an IndexedDB/sessionStorage
    // receipt fallback. The selected photo must be kept by its owner until
    // R2 upload succeeds, even if the D1 ledger was already committed.
    throw Error('R2への画像保存に失敗しました。端末に新しい画像コピーは作成していません。元の写真を保管し、通信回復後に再度添付してください：'+error.message)
  }
  receiptImageIds.value = new Set([...receiptImageIds.value, entryId])
}

const receiptImageIds = ref(new Set())
// Only published household photos are visible here; this list never grants deletion.
const householdReceiptIndex = ref(new Map())
async function fetchHouseholdReceiptIndex(ids) {
  if (familyIdentity.value?.role !== 'owner') return []
  const pages=[]
  for(let offset=0;offset<ids.length;offset+=100){
    const batch=ids.slice(offset,offset+100)
    const response=await fetch('/api/family-finance/household-receipts?ids='+batch.join(','),{
      credentials:'same-origin',cache:'no-store'
    })
    const data=await response.json().catch(()=>({}))
    if(!response.ok || data.ok!==true || !Array.isArray(data.items))
      throw Error('家庭小票一覧を取得できません')
    pages.push(...data.items)
  }
  return pages
}
async function fetchHouseholdReceiptImage(entryId) {
  const response=await fetch('/api/family-finance/household-receipts/'+Number(entryId),{
    credentials:'same-origin',cache:'no-store'
  })
  if(!response.ok)throw Error('家庭小票を読み込めません（HTTP '+response.status+'）')
  const blob=await response.blob()
  if(!['image/webp','image/jpeg'].includes(blob.type)||blob.size<1||blob.size>204800)
    throw Error('家庭小票の画像形式を確認できません')
  return blob
}
const receiptMigrationInfo = ref('')
// Only the original PWA can read its existing legacy IndexedDB receipts.
// SHA-256-verified R2 migration removes a local copy only after upload proof.
let legacyReceiptRecoveryRunning=false
let legacyReceiptScanOwner=''
async function recoverLegacyReceiptsAfterOwnerLogin(identity){
  const actor=identity?.user_id
  if(!actor||identity.role!=='owner'||locked.value||
     legacyReceiptRecoveryRunning||legacyReceiptScanOwner===actor)return
  const ticket=ownerBootstrap
  legacyReceiptRecoveryRunning=true
  try{
    const ids=await listReceiptImageIds()
    if(ticket!==ownerBootstrap||locked.value||familyIdentity.value?.user_id!==actor)return
    if(!ids.length){legacyReceiptScanOwner=actor;return}
    const result=await migrateLegacyReceipts()
    if(ticket!==ownerBootstrap||locked.value||familyIdentity.value?.user_id!==actor)return
    const remaining=result.failed+result.conflicts
    receiptMigrationInfo.value='R2へ移行 '+(result.migrated+result.removedAlreadyCloud)+
      '件・端末に残る未完了 '+remaining+'件'
    if(!remaining)legacyReceiptScanOwner=actor
    if(result.migrated||result.removedAlreadyCloud||result.removedDeleted)
      await refreshReceiptImageIds()
    if(remaining)flash('旧レシート '+remaining+'件は未同期です。元の画像を保持し、通信回復後に再試行します')
  }catch(error){
    if(ticket===ownerBootstrap&&familyIdentity.value?.user_id===actor)
      receiptMigrationInfo.value='旧レシートのR2同期は未完了です：'+error.message
  }finally{legacyReceiptRecoveryRunning=false}
}
async function migrateReceiptsNow() {
  try {
    const result=await migrateLegacyReceipts()
    if(result.total) {
      receiptMigrationInfo.value='R2へ移行 '+(result.migrated+result.removedAlreadyCloud)+'件・端末から削除 '+
        (result.migrated+result.removedAlreadyCloud+result.removedDeleted)+'件・未完了 '+(result.failed+result.conflicts)+'件'
      if(result.failed || result.conflicts)
        flash('R2同期未完了の画像が'+(result.failed+result.conflicts)+'件あります。端末の画像は保持しました')
    }
    await refreshReceiptImageIds()
  }catch(error){receiptMigrationInfo.value='R2画像の同期ができません：'+error.message}
}
const viewedReceiptUrl = ref('')
const viewedReceiptId = ref(null)
let receiptIndexRequest=0
const receiptIndexWarning=ref('')
async function refreshReceiptImageIds() {
  const requestId=++receiptIndexRequest
  const ids=[...new Set([...entries.value,...detailSourceEntries.value]
    .map(row=>Number(row.id)).filter(id=>Number.isSafeInteger(id)&&id>0))]
  if(!ids.length){
    receiptImageIds.value=new Set()
    householdReceiptIndex.value=new Map()
    receiptIndexWarning.value=''
    return
  }
  // The family's image index is independent of legacy owner R2/IndexedDB.
  // Never silently replace a failed household lookup with an empty list:
  // that would hide another household member's already-saved receipt button.
  const [remote,local,household]=await Promise.allSettled([
    listR2ReceiptsByIds(ids),listReceiptImageIds(),fetchHouseholdReceiptIndex(ids)
  ])
  if(requestId!==receiptIndexRequest)return
  const wanted=new Set(ids)
  const warnings=[]
  if(household.status==='fulfilled'){
    householdReceiptIndex.value=new Map(household.value.map(row=>[Number(row.entry_id),row]))
  }else{
    warnings.push('家族の小票を確認できません')
    console.warn('Household receipt index refresh skipped:',household.reason)
  }
  if(remote.status==='rejected'){
    warnings.push('小票のクラウド一覧を確認できません')
    console.warn('Owner receipt index refresh skipped:',remote.reason)
  }
  if(local.status==='rejected')console.warn('Local receipt index refresh skipped:',local.reason)
  // Keep known-good markers if the owner R2 metadata query transiently fails;
  // fresh per-source results replace their portions when available.
  receiptImageIds.value=new Set([
    ...(remote.status==='fulfilled'?remote.value.map(item=>item.entryId):
      [...receiptImageIds.value].filter(id=>wanted.has(Number(id)))),
    ...(local.status==='fulfilled'?local.value.filter(id=>wanted.has(Number(id))):[]),
    ...[...householdReceiptIndex.value.keys()].filter(id=>wanted.has(id))
  ])
  receiptIndexWarning.value=warnings.length
    ?warnings.join('・')+'。再試行してください。':''
}
let receiptViewRequest=0
async function viewReceipt(entryId) {
  const request=++receiptViewRequest,ownerCurrent=ownerRequestScope()
  const stillCurrent=()=>request===receiptViewRequest&&ownerCurrent()
  if(!stillCurrent())return
  // Display another family member's approved receipt without importing or copying it.
  if(householdReceiptIndex.value.get(Number(entryId))?.source==='member'){
    try{
      const sharedBlob=await fetchHouseholdReceiptImage(entryId)
      if(!stillCurrent())return
      if(viewedReceiptUrl.value)URL.revokeObjectURL(viewedReceiptUrl.value)
      viewedReceiptUrl.value=URL.createObjectURL(sharedBlob)
      viewedReceiptId.value=entryId
    }catch(error){if(stillCurrent())flash(error.message)}
    return
  }
  let blob=null,cloudError=null
  try { blob=await getR2Receipt(entryId) }
  catch(error){cloudError=error}
  if(!stillCurrent())return
  if(cloudError?.status===410) {
    try { await deleteReceiptImage(Number(entryId)) } catch {}
    receiptImageIds.value=new Set([...receiptImageIds.value].filter(id=>Number(id)!==Number(entryId)))
    return flash('別の端末で削除された画像です。端末に残っていた旧画像も削除しました')
  }
  if(!blob) {
    try { blob=await getReceiptImage(entryId) } catch {}
  }
  if(!stillCurrent())return
  if(!blob) {
    if(cloudError)return flash('R2から画像を読み込めません：'+cloudError.message)
    receiptImageIds.value=new Set([...receiptImageIds.value].filter(id=>Number(id)!==Number(entryId)))
    return flash('レシート画像は保存されていません')
  }
  if (viewedReceiptUrl.value) URL.revokeObjectURL(viewedReceiptUrl.value)
  viewedReceiptUrl.value = URL.createObjectURL(blob)
  viewedReceiptId.value = entryId
}
function closeReceipt() {
  receiptViewRequest++
  if (viewedReceiptUrl.value) URL.revokeObjectURL(viewedReceiptUrl.value)
  viewedReceiptUrl.value = ''
  viewedReceiptId.value = null
}
const canDeleteReceipt = computed(()=>!!viewedReceiptUrl.value &&
  !householdReceiptIndex.value.has(Number(viewedReceiptId.value)) ||
  (!!viewedReceiptUrl.value && householdReceiptIndex.value.get(Number(viewedReceiptId.value))?.source==='legacy'))
async function removeReceiptImage() {
  if(!canDeleteReceipt.value)return flash('他の家族が保存した小票は削除できません')
  if (!confirm('R2と端末のレシート画像のみ削除します。記帳済み明細は残ります。よろしいですか？')) return
  const id=Number(viewedReceiptId.value)
  try {
    await deleteR2Receipt(id)
    await deleteReceiptImage(id)
    try{pendingReceiptMarkers.value=clearPendingReceipt(id)}catch{}
    receiptImageIds.value=new Set([...receiptImageIds.value].filter(item=>item!==id))
    closeReceipt()
    flash('R2と端末の画像を削除しました。記帳済み明細は保持しています')
  }catch(error){flash('画像の削除を確認できません：'+error.message)}
}
// Bulk image removal from 管理 → その他; neither R2 nor local removal touches D1 ledger.
function onReceiptImagesCleared() {
  closeReceipt()
  receiptImageIds.value = new Set()
}
function onReceiptImagesRemoved(ids) {
  if (!Array.isArray(ids)) return
  const removed = new Set(ids.map(Number))
  if (removed.has(Number(viewedReceiptId.value))) closeReceipt()
  receiptImageIds.value = new Set([...receiptImageIds.value].filter(id => !removed.has(id)))
}

const editingEntry = ref(null)
const INCOME_CATEGORIES = ref([])
const categoryDefaults = ref({expense:'',income:'',transfer:''})
const categoryIcons = ref({})
const categoryDisplayNames = ref({})
const availableIcons = computed(() => {
  const used = new Set(Object.values(categoryIcons.value))
  const existingLabels = new Set(categories.value.map(name => categoryDisplayNames.value[name] || name))
  return ICON_LIBRARY.filter(icon => icon.id === 'other' || (!used.has(icon.id) && !existingLabels.has(icon.label)))
})
const categoryIconPath = name => ICON_LIBRARY.find(icon => icon.id === categoryIcons.value[name])?.path || ICON_LIBRARY.find(icon => icon.id === 'other').path
// Category identifiers and labels are both owned by D1 category_source.
const categoryLabel = name => categoryDisplayNames.value[name] || name
async function loadCategoryMetadata() {
  const rows = await api('category-source')
  if (!Array.isArray(rows) || !rows.some(row => row.entry_type === 'income') || !rows.some(row => row.entry_type === 'expense'))
    throw Error('カテゴリ設定の更新が必要です。管理者に確認してください')
  categories.value = sortOtherLast(rows.filter(row => row.entry_type === 'expense').map(row => row.category))
  INCOME_CATEGORIES.value = sortOtherLast(rows.filter(row => row.entry_type === 'income').map(row => row.category))
  categoryDefaults.value = Object.fromEntries(['expense','income','transfer'].map(type => [type,rows.find(row => row.entry_type === type && Number(row.is_default) === 1)?.category || rows.find(row => row.entry_type === type)?.category || '']))
  categoryIcons.value = Object.fromEntries(rows.filter(row => row.icon).map(row => [row.category, row.icon]))
  categoryDisplayNames.value = Object.fromEntries(rows.filter(row => row.display_name).map(row => [row.category, row.display_name]))
}

// Financial data and preferences live in D1. The token stays in memory;
// the HttpOnly cookie restores sessions across PWA reloads.
const rememberDevice = ref(true)
const token = ref('')
// Purge credentials from previously installed PWA versions at startup.
try{sessionStorage.removeItem('kakeibo-device-session');sessionStorage.removeItem('kakeibo-token')}catch{}
const locked = ref(sessionStorage.getItem('kakeibo-logged-out') === '1')
// Never render the unverified legacy page while HomeFlow SSO is still being
// checked: on iPhone it appeared interactive but belonged to no actor.
const identityBootstrapping=ref(!locked.value)
const familyIdentity=ref(null)
// Only a server-verified identity in this running JS context can keep the
// existing page on foreground. Never cache credentials or private ledger data.
const ssoBootstrapChecked=ref(false)
const HOMEFLOW_FOREGROUND_RECHECK_MS=60_000
let lastHomeflowVerifiedAt=0
let foregroundVerification=null
let ownerBootstrap=0
// Bind asynchronous work to the verified actor AND this login generation.
// Even the same user logging back in must not receive a previous session's
// delayed reads, 401 handlers or queued draft writes.
function ownerRequestScope(){
 const revision=ownerBootstrap,identity=familyIdentity.value
 return ()=>revision===ownerBootstrap&&!locked.value&&identity?.role==='owner'&&
  familyIdentity.value?.user_id===identity.user_id&&
  familyIdentity.value?.household_id===identity.household_id&&
  familyIdentity.value?.role===identity.role
}
function clearOwnerPrivateState(){
 ownerBootstrap++;loadRequestId++;yearRequestId++;detailRequestId++;receiptIndexRequest++
 // Suspend draft watchers before scrubbing memory. Saved device/cloud drafts
 // remain recoverable; privacy cleanup must never write an empty tombstone.
 draftHydrated=false
 if(draftIdleTimer)clearTimeout(draftIdleTimer)
 if(draftSyncInterval)clearInterval(draftSyncInterval)
 draftIdleTimer=null;draftSyncInterval=null
 draftCurrentSnapshot=null;draftCurrentSignature='null';draftRemoteSignature='null'
 draftRemoteKnown=false;draftCloudConflictTimestamp=0
 forms.value=[];input.value='';draftRecoveryInfo.value=''
 loadedMonth='';loadedYear=null;paymentSettingsLoaded=false;paymentSettingsLoading=null
 entries.value=[];stats.value=null;annualStats.value=null;pendingTransfers.value=[]
 rules.value=[];merchantPaymentRules.value=[];customCategoryRules.value=[]
 paymentSources.value=[];paymentSourceMeta.value={};paymentClosingDays.value={}
 defaultPaymentSource.value='';importPaymentSource.value='';scanImportPaymentSource.value=''
 categories.value=[];INCOME_CATEGORIES.value=[];categoryDefaults.value={expense:'',income:'',transfer:''}
 categoryIcons.value={};categoryDisplayNames.value={}
 detailSourceEntries.value=[];detailFilter.value=null;prepaidHistoryFilter.value=null
 detailLoading.value=false;editingEntry.value=null;editListReturn.value=null
 editReceiptImage.value=null;editReceiptFileName.value='';editReceiptVersion.value=null
 pendingReceiptImage.value=null;pendingReceiptFileName.value='';pendingReceiptUploads.value=[]
 receiptImageIds.value=new Set();householdReceiptIndex.value=new Map()
 receiptSaveError.value='';receiptIndexWarning.value='';receiptMigrationInfo.value=''
 pageLoadError.value='';annualLoadError.value='';ocrWarning.value='';aiQuota.value=null
 busy.value='';ocrEngine.value='';editSaving.value=false;receiptRetryBusy.value=false
 transferActionId.value=null
 closeReceipt()
 clearNotification()
}
async function restoreVerifiedOwner(identity){
 const ticket=++ownerBootstrap
 try{
  await restoreAppState()
  if(ticket!==ownerBootstrap||familyIdentity.value?.user_id!==identity.user_id)return
  await Promise.allSettled([load(),loadYear(),loadTransfers()])
  if(ticket===ownerBootstrap&&familyIdentity.value?.user_id===identity.user_id)
    void recoverLegacyReceiptsAfterOwnerLogin(identity)
 }catch(error){if(ticket===ownerBootstrap)flash(error.message)}
}
function onFamilyIdentityChange(identity){
 const previous=familyIdentity.value
 const changed=!!previous&&(previous.user_id!==identity?.user_id||
  previous.household_id!==identity?.household_id||previous.role!==identity?.role)
 if(changed&&identity?.role==='owner'){
  clearOwnerPrivateState()
  locked.value=true
 }
 if(identity?.user_id){
  lastHomeflowVerifiedAt=Date.now()
  try{sessionStorage.removeItem('kakeibo-logged-out')}catch{}
 }else lastHomeflowVerifiedAt=0
 familyIdentity.value=identity?.user_id?identity:null
 if(identity?.role==='member'||!identity){
  clearOwnerPrivateState()
  locked.value=true
  token.value=''
  sessionStorage.removeItem('kakeibo-device-session')
  return
 }
 if(identity.role==='owner'){
  const shouldLoad=locked.value
  locked.value=false
  // The original UI and account are restored by a verified HomeFlow owner
  // without another legacy login prompt.
  if(shouldLoad)void restoreVerifiedOwner(identity)
 }
}
async function logoutFamilyMember(){
 if(!familyIdentity.value||familyIdentity.value.role!=='member')return
 if(!confirm('家庭账户からログアウトしますか？'))return
 try{
  const response=await fetch('/api/homeflow-sso/logout',{
   method:'POST',credentials:'same-origin',cache:'no-store'
  })
  if(!response.ok)throw Error('HTTP '+response.status)
  onFamilyIdentityChange(null)
  sessionStorage.setItem('kakeibo-logged-out','1')
 }catch(e){flash('HomeFlow のログアウトに失敗しました：'+e.message)}
}
const PENDING_LOGOUT_KEY='kakeibo-server-logout-pending-v1'
const PENDING_HF_LOGOUT_KEY='kakeibo-homeflow-logout-pending-v1'
const serverLogoutPending=ref((()=>{try{return localStorage.getItem(PENDING_LOGOUT_KEY)==='1'}catch{return false}})())
let logoutRevocationPromise=null
async function completeServerLogout(oldSession=''){
  if(logoutRevocationPromise)return logoutRevocationPromise
  logoutRevocationPromise=(async()=>{
    try{
      // Revocation MUST cover both old device credentials and HomeFlow SSO.
      // Otherwise logout would be followed by automatic owner re-entry.
      const legacy=await fetch('/api/auth/logout',{
        method:'POST',credentials:'same-origin',headers:oldSession?{'x-session':oldSession}:{}
      })
      if(!legacy.ok)throw Error('旧会话撤销失败 '+legacy.status)
      if(localStorage.getItem(PENDING_HF_LOGOUT_KEY)==='1'||familyIdentity.value){
        const homeflow=await fetch('/api/homeflow-sso/logout',{
         method:'POST',credentials:'same-origin',
         headers:{Origin:window.location.origin,'Content-Type':'application/json'},
         body:JSON.stringify({})
        })
        if(!homeflow.ok)throw Error('HomeFlow 撤销失败 '+homeflow.status)
        localStorage.removeItem(PENDING_HF_LOGOUT_KEY)
      }
      localStorage.removeItem(PENDING_LOGOUT_KEY)
      serverLogoutPending.value=false
      return true
    }catch{
      serverLogoutPending.value=true
      return false
    }
  })()
  try{return await logoutRevocationPromise}finally{logoutRevocationPromise=null}
}
function onConnectionRestored(){
  if(serverLogoutPending.value)void completeServerLogout()
  if(familyIdentity.value?.role==='owner'&&!locked.value)
    void recoverLegacyReceiptsAfterOwnerLogin(familyIdentity.value)
}
async function signIn(code) {
  // Never replace a still-live cookie before its prior logout has been confirmed.
  if(serverLogoutPending.value && !await completeServerLogout())
    throw Error('前回のサーバーログアウトが未完了です。通信回復後にもう一度お試しください')
  const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, remember: rememberDevice.value }) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'アクセスコードを確認してください')
  token.value = result.session
  sessionStorage.removeItem('kakeibo-device-session') // purge legacy JS-readable sessions
  sessionStorage.removeItem('kakeibo-logged-out')
  sessionStorage.removeItem('kakeibo-token')
  locked.value = false
}
async function logout() {
  if (busy.value || editSaving.value || transferActionId.value !== null) return flash('処理が完了してからログアウトしてください')
  if (!confirm('ログアウトしますか？記帳済み明細とR2画像は保持されます。未同期の端末画像は次回ログイン後に再同期できます。')) return
  // Explicit logout is a useful synchronization boundary; the local draft
  // remains available even if the cloud copy cannot be updated.
  await persistDraftLocally()
  await syncDraftToD1()
  const oldSession = token.value
  token.value = ''
  sessionStorage.removeItem('kakeibo-device-session')
  sessionStorage.removeItem('kakeibo-token')
  sessionStorage.setItem('kakeibo-logged-out', '1')
  locked.value = true
  // Persist the SSO revocation obligation so a failed network call is retried.
  if(familyIdentity.value)try{localStorage.setItem(PENDING_HF_LOGOUT_KEY,'1')}catch{}
  familyIdentity.value=null
  clearOwnerPrivateState()
  // Persist only a revocation marker (never credentials), then retry on reconnect.
  serverLogoutPending.value=true
  try{localStorage.setItem(PENDING_LOGOUT_KEY,'1')}
  catch{flash('端末にログアウト再確認の状態を保存できません。接続を確認してください')}
  if(!await completeServerLogout(oldSession))
    flash('端末はログアウトしましたが、サーバー側は未確認です。通信回復時に再試行します')
}
const loginSheetOpen=ref(false)
const loginSheetBusy=ref(false)
const loginSheetError=ref('')
let loginPromise=null
let loginResolver=null
let rejectedSession=''
async function ensureLogin(){
  if(loginPromise)return loginPromise
  loginSheetOpen.value=true
  loginSheetError.value=''
  loginPromise=new Promise((resolve,reject)=>{loginResolver={resolve,reject}}).finally(()=>{
    loginPromise=null
    loginResolver=null
    loginSheetOpen.value=false
    loginSheetBusy.value=false
  })
  return loginPromise
}
async function submitLoginSheet(code){
  if(loginSheetBusy.value)return
  loginSheetBusy.value=true
  loginSheetError.value=''
  try{await signIn(code);loginResolver?.resolve()}
  catch(error){loginSheetError.value=error.message||'ログインできません'}
  finally{loginSheetBusy.value=false}
}
function cancelLoginSheet(){
  if(loginSheetBusy.value)return
  loginResolver?.reject(Error('ログインをキャンセルしました'))
}
async function unlock() {
  if(familyIdentity.value?.role==='member')return flash('成员只能使用自己的 HomeFlow 身份，不能进入旧账本管理')
  try { await ensureLogin(); await restoreAppState(); await Promise.all([load(), loadYear(), loadTransfers()]) }
  catch (error) { flash(error.message) }
}
async function api(path, opt = {}) {
  // The HttpOnly cookie authenticates requests after a PWA reload.
  // On 401, ensureLogin requests the access code once for concurrent calls.
  const requestToken = token.value
  const stillCurrent=ownerRequestScope()
  const assertCurrent=()=>{if(!stillCurrent())throw Error('アカウントの認証が変更されました。もう一度読み込んでください')}
  assertCurrent()
  const r = await fetch('/api/' + path, {
    ...opt, headers: { ...(opt.body instanceof FormData ? {} : { 'content-type': 'application/json' }), 'x-session': requestToken, ...(opt.headers || {}) }
  })
  assertCurrent()
  if (r.status === 401) {
    // The old access code cannot repair an expired HomeFlow owner session.
    // Clear all on-screen private data and return to the unified login.
    const denied=await r.clone().json().catch(()=>null)
    assertCurrent()
    if(denied?.code==='HOMEFLOW_OWNER_REQUIRED'){
      onFamilyIdentityChange(null)
      throw Error('请先以管理员 HomeFlow 账号重新登录，才能查看原有个人资产')
    }
    // Unified HomeFlow sessions must never fall back to a legacy access-code
    // prompt when an ordinary API returns 401. Re-enter HomeFlow safely.
    if (familyIdentity.value?.role === 'owner') {
      onFamilyIdentityChange(null)
      throw Error('HomeFlow の認証が切れました。もう一度ログインしてください')
    }
    // A late request after logout must not open the obsolete access-code
    // prompt or quietly render data for an unauthenticated actor.
    if(locked.value||!familyIdentity.value)
      throw Error('HomeFlow の認証が切れました。もう一度ログインしてください')
    // A different legacy request may already have refreshed the session.
    if (token.value !== requestToken) return api(path, opt)
    if (rejectedSession !== requestToken) {
      rejectedSession = requestToken
      token.value = ''
      sessionStorage.removeItem('kakeibo-device-session')
    }
    await ensureLogin()
    return api(path, opt)
  }
  const d = await r.json()
  assertCurrent()
  if (!r.ok) throw new Error(d.error || 'リクエストに失敗しました')
  return d
}

const yen = n => '¥' + Number(n || 0).toLocaleString('ja-JP')
let flashTimer
const flash = t => { notify(t); msg.value = '' }

const pageLoadError = ref('')
const annualLoadError = ref('')
let loadedMonth = ''
let loadedYear = null
async function fetchMonthEntries(targetMonth) {
  const all = []
  let cursor = 0
  for (;;) {
    const page = await api('entries?month=' + targetMonth + '&cursor=' + cursor)
    if (!Array.isArray(page)) throw Error('月別明細の形式が正しくありません')
    for (const row of page) {
      if (!Number.isSafeInteger(Number(row.id)) || Number(row.id) <= cursor) throw Error('読み込み順序が変更されました')
      cursor = Number(row.id)
      all.push(row)
    }
    if (page.length < 500) return all
  }
}
let loadRequestId = 0
async function load() {
  const requestId = ++loadRequestId
  const requestedMonth = month.value
  const actor=familyIdentity.value?.user_id
  const stillActive=()=>requestId===loadRequestId&&requestedMonth===month.value&&
   (!actor||(familyIdentity.value?.user_id===actor&&!locked.value))
  if (loadedMonth !== requestedMonth) { entries.value = []; stats.value = null }
  pageLoadError.value = ''
  try {
    if (!rules.value.length){
      const nextRules=await api('rules')
      if(!stillActive())return
      rules.value=nextRules
    }
    if (!paymentSettingsLoaded) await loadPaymentSettings()
    if(!stillActive())return
    await loadCategoryMetadata()
    if(!stillActive())return
    let nextEntries, nextStats
    // Entries and totals are different D1 reads; a concurrent write can land
    // between them. Retry once instead of showing contradictory financial data.
    for (let attempt=0; attempt<2; attempt++) {
      [nextEntries, nextStats]=await Promise.all([fetchMonthEntries(requestedMonth),api('stats?month='+requestedMonth)])
      if(!stillActive())return
      if (monthLedgerMatchesStats(nextEntries,nextStats)) break
      if (attempt===1) throw Error('記録と集計の更新時点が一致しません。もう一度読み込んでください')
    }
    if(!stillActive())return
    entries.value = nextEntries
    // Receipt badges are needed on the ledger screen, not during text entry
    // or a save that happens to refresh the monthly ledger in the background.
    if (tab.value === 'list') void refreshReceiptImageIds()
    stats.value = nextStats
    loadedMonth = requestedMonth
  } catch (e) {
    if (requestId === loadRequestId && requestedMonth === month.value) {
      loadedMonth = ''
      entries.value = []
      stats.value = null
      pageLoadError.value = '月別データを読み込めませんでした：' + e.message
      flash(pageLoadError.value)
    }
  }
}
let yearRequestId = 0
async function loadYear() {
  const requestId = ++yearRequestId
  const year = selectedYear.value
  const actor=familyIdentity.value?.user_id
  if (loadedYear !== year) annualStats.value = null
  annualLoadError.value = ''
  try {
    const nextStats = await api('stats?year=' + year)
    if (requestId === yearRequestId && year === selectedYear.value &&
        (!actor||(familyIdentity.value?.user_id===actor&&!locked.value))) {
      annualStats.value = nextStats
      loadedYear = year
    }
  } catch (e) {
    if (requestId === yearRequestId && year === selectedYear.value) {
      annualStats.value = null
      loadedYear = null
      annualLoadError.value = '年間集計の読み込みに失敗しました：' + e.message
      flash(annualLoadError.value)
    }
  }
}
// Cold starts verify the server cookie before mounting any private ledger or
// member workspace. One /me call replaces the old /status + /me waterfall.
async function requestVerifiedHomeflowIdentity(){
 const response=await fetch('/api/homeflow-sso/me',{credentials:'same-origin',cache:'no-store'})
 if(!response.ok)return null
 const proof=await response.json()
 if(proof.ok===true&&proof.ledger_access===false&&
    typeof proof.identity?.user_id==='string'&&
    typeof proof.identity?.household_id==='string'&&
    ['member','owner'].includes(proof.identity?.role))return proof.identity
 return null
}
async function routeNewFamilyMemberToIsolatedLogin(){
 try{
  const identity=await requestVerifiedHomeflowIdentity()
  if(identity){
   onFamilyIdentityChange(identity)
   // The owner gets the original UI only after verified owner identity;
   // a member always opens the identity-scoped member controller.
   return identity.role==='member'
  }
  onFamilyIdentityChange(null)
  return true
 }catch{
  // A bad connection must never expose the old owner's private ledger.
  onFamilyIdentityChange(null)
  return true
 }
}
// A running, previously verified PWA can keep its layout on foreground.
// Backend authorization remains mandatory for every write/read. Revoked,
// expired or switched identities scrub the previous actor after introspection.
function onHomeflowForeground(){
 if(document.visibilityState!=='visible'||identityBootstrapping.value||
    !familyIdentity.value||serverLogoutPending.value||foregroundVerification||
    Date.now()-lastHomeflowVerifiedAt<HOMEFLOW_FOREGROUND_RECHECK_MS)return
 const previous=familyIdentity.value
 const revision=ownerBootstrap
 foregroundVerification=(async()=>{
  let current=null
  try{current=await requestVerifiedHomeflowIdentity()}catch{/* Fail closed below. */}
  if(revision!==ownerBootstrap||familyIdentity.value?.user_id!==previous.user_id||
     familyIdentity.value?.role!==previous.role)return
  if(!current||current.user_id!==previous.user_id||
     current.household_id!==previous.household_id||
     current.role!==previous.role)onFamilyIdentityChange(null)
  else lastHomeflowVerifiedAt=Date.now()
 })().finally(()=>{foregroundVerification=null})
}
onMounted(()=>{
 window.addEventListener('online',onConnectionRestored)
 document.addEventListener('visibilitychange',onHomeflowForeground)
 cleanupReceiptImages().catch(() => {}) // Never silently delete images.
 void (async()=>{
  try{
   if(serverLogoutPending.value&&!await completeServerLogout()){
    onFamilyIdentityChange(null)
    return
   }
   if(!locked.value){
    await routeNewFamilyMemberToIsolatedLogin()
    ssoBootstrapChecked.value=true
   }
  }catch(e){
   onFamilyIdentityChange(null)
   flash('HomeFlow の確認に失敗しました。再ログインしてください。')
  }finally{
   // Identity unlocks the page immediately; D1 data loads after render.
   identityBootstrapping.value=false
   if(familyIdentity.value?.role==='owner')
    void restoreVerifiedOwner(familyIdentity.value)
  }
 })()
})

// Only a successful cross-month edit may restore its date after the month
// watcher and any category-details reload complete. Normal month changes reset.
let pendingEditMonthReturn = null
watch(month, async () => {
  const returning = pendingEditMonthReturn?.month === month.value ? pendingEditMonthReturn : null
  pendingEditMonthReturn = null
  if (!returning) editListReturn.value = null
  // A manually selected month leaves the previous billing-period drilldown.
  if (!returning && detailFilter.value?.period === 'card-bill') {
    detailRequestId++
    detailLoading.value = false
    detailFilter.value = null
    detailSourceEntries.value = []
    entryTypeFilter.value = 'all'
  }
  selectedDay.value = ''
  calendarExpanded.value = false
  swipedEntryId.value = null
  swipedReceiptId.value = null
  visibleEntryCount.value = 20
  await load()
  if (tab.value === 'list' && detailFilter.value?.period === 'month')
    await openCategoryDetails(detailFilter.value.category, detailFilter.value.type, 'month', detailFilter.value.paymentMethod || '', !!returning)
  if (returning && tab.value === 'list' && month.value === returning.month) {
    selectedDay.value = returning.selectedDay
    calendarExpanded.value = returning.calendarExpanded
  }
})
watch(selectedYear, async () => { editListReturn.value = null; visibleEntryCount.value = 20; await loadYear(); if (tab.value === 'list' && detailFilter.value?.period === 'year') await openCategoryDetails(detailFilter.value.category, detailFilter.value.type, 'year', detailFilter.value.paymentMethod || '') })
watch(tab, value => {
  if (value === 'stat' && statsPeriod.value === 'year') loadYear()
  if (value === 'list') {
    editListReturn.value = null
    visibleEntryCount.value = 20
    void refreshReceiptImageIds()
  }
  // Reset the vertical position on tab changes like a native app.
  window.scrollTo(0, 0)
})
watch(statsPeriod, value => { if (tab.value === 'stat' && value === 'year') loadYear() })

const recognitionMode = ref('statement')
const entryInputMode = ref('manual')
// AI OCR requires explicit opt-in on each device. Never auto-enable AI from D1.
const OCR_PREF_KEY = 'kakeibo-ai-ocr-enabled'
const aiOcrEnabled = ref((() => {
  try { return localStorage.getItem(OCR_PREF_KEY) === 'true' }
  catch { return false }
})())
const aiQuota = ref(null)
async function refreshAiQuota() {
  try { aiQuota.value=await api('ai-ocr/quota') }
  catch { aiQuota.value=null }
}
function setAiOcrEnabled(checked) {
  try {
    localStorage.setItem(OCR_PREF_KEY, String(checked === true))
    aiOcrEnabled.value = checked === true
    if (checked) void refreshAiQuota()
  } catch(e) { flash('この端末にAI OCR設定を保存できませんでした：'+e.message) }
}
watch(entryInputMode, value => { if (value === 'scan') void refreshAiQuota() })

// Edits are written to device IndexedDB immediately; D1 is a 30-second backup.
// Store only serializable form fields, never receipt-image blobs.
const draftRecoveryInfo = ref('')
const DRAFT_KEY = 'unsaved_draft'
const DRAFT_SYNC_MS = 30000
const DRAFT_IDLE_SYNC_MS = 4000
const DRAFT_TTL_MS = 7 * 86400000
let draftHydrated = false
let draftLocalQueue = Promise.resolve()
let draftWriteQueue = Promise.resolve()
let draftSyncInFlight = null
let draftSyncInterval = null
let draftIdleTimer = null
let draftDeviceErrorShown = false
let draftCloudErrorShown = false
let draftRemoteKnown = false
let draftCloudConflictTimestamp = 0
let draftCurrentSnapshot = null
let draftCurrentSignature = 'null'
let draftRemoteSignature = 'null'

function draftSignature(snapshot) {
  if (!snapshot || snapshot.deleted || !Array.isArray(snapshot.forms) ||
      !(snapshot.forms.length || String(snapshot.input || '').trim())) return 'null'
  return JSON.stringify({
    mode:snapshot.mode === 'scan' ? 'scan' : 'manual',
    input:String(snapshot.input || '').slice(0,100000),
    forms:snapshot.forms
  })
}
function validDraft(snapshot) {
  return snapshot && typeof snapshot === 'object' && Number.isFinite(Number(snapshot.updatedAt)) &&
    Date.now() - Number(snapshot.updatedAt) < DRAFT_TTL_MS &&
    (snapshot.deleted === true || (Array.isArray(snapshot.forms) && typeof snapshot.input === 'string'))
}
function snapshotDraft() {
  const formsWithoutImages = forms.value.slice(0,150).map(form => ({
    ...form, receiptImage:null, receiptFileName:''
  }))
  const draftInput = input.value.slice(0,100000)
  return formsWithoutImages.length || draftInput.trim()
    ? { updatedAt:Date.now(),mode:entryInputMode.value,input:draftInput,forms:formsWithoutImages }
    : { updatedAt:Date.now(),deleted:true }
}
function queueDeviceDraft(snapshot) {
  draftLocalQueue = draftLocalQueue.catch(() => {}).then(() => writeDeviceDraft(snapshot))
  return draftLocalQueue
}
function persistDraftLocally() {
  if (!draftHydrated) return Promise.resolve()
  const snapshot=snapshotDraft()
  const signature=draftSignature(snapshot)
  if (signature === draftCurrentSignature) return draftLocalQueue
  draftCurrentSnapshot=snapshot
  draftCurrentSignature=signature
  return queueDeviceDraft(snapshot).catch(error => {
    if (!draftDeviceErrorShown) {
      draftDeviceErrorShown=true
      flash('端末への下書き保存に失敗しました：'+error.message)
    }
  })
}
function queueDraftSave(snapshot) {
  // Ordered cloud writes stop an older response from overriding a newer backup.
  const stillCurrent=ownerRequestScope()
  draftWriteQueue = draftWriteQueue.catch(() => {}).then(() => {
    if(!stillCurrent())throw Error('アカウントの認証が変更されました。下書きは端末に保持されています')
    return snapshot && !snapshot.deleted
      ? api('app-state',{method:'PUT',body:JSON.stringify({key:DRAFT_KEY,value:snapshot})})
      : api('app-state?key='+DRAFT_KEY,{method:'DELETE'})
  })
  return draftWriteQueue
}
async function syncDraftToD1() {
  if (!draftHydrated || locked.value) return
  if (draftSyncInFlight) return draftSyncInFlight
  const stillCurrent=ownerRequestScope()
  draftSyncInFlight=(async()=>{
    try {
      // Recover connectivity before writing over a cloud state we never read.
      if (!draftRemoteKnown) {
        const state=await api('app-state')
        if(!stillCurrent())return
        const cloud=validDraft(state.unsaved_draft) ? state.unsaved_draft : null
        draftRemoteSignature=draftSignature(cloud)
        draftRemoteKnown=true
        draftCloudConflictTimestamp=Number(cloud?.updatedAt || 0)
      }
      if (draftCloudConflictTimestamp > Number(draftCurrentSnapshot?.updatedAt || 0)) {
        if (!draftCloudErrorShown) {
          draftCloudErrorShown=true
          flash('クラウドに新しい下書きがあります。再ログインして確認してください')
        }
        return
      }
      if (draftCurrentSignature === draftRemoteSignature) return
      const signature=draftCurrentSignature
      const snapshot=draftCurrentSnapshot
      await draftLocalQueue.catch(() => {})
      if(!stillCurrent())return
      await queueDraftSave(snapshot)
      if(!stillCurrent())return
      draftRemoteSignature=signature
      draftCloudErrorShown=false
      draftCloudConflictTimestamp=0
    } catch(error) {
      if (stillCurrent()&&!draftCloudErrorShown) {
        draftCloudErrorShown=true
        flash('下書きのクラウド同期に失敗しました。端末内の下書きは保持されます：'+error.message)
      }
    }
  })()
  try { await draftSyncInFlight } finally { draftSyncInFlight=null }
}
function scheduleDraftIdleSync(){
  if(draftIdleTimer)clearTimeout(draftIdleTimer)
  if(!draftHydrated||locked.value)return
  draftIdleTimer=setTimeout(()=>{
    draftIdleTimer=null
    void syncDraftToD1()
  },DRAFT_IDLE_SYNC_MS)
}
function onDraftVisibilityChange(){
  if(document.visibilityState!=='hidden')return
  if(draftIdleTimer)clearTimeout(draftIdleTimer)
  draftIdleTimer=null
  void syncDraftToD1()
}
async function restoreAppState() {
  const actor=familyIdentity.value?.user_id
  const ticket=ownerBootstrap
  const stillActive=()=>!actor||(
    ticket===ownerBootstrap&&familyIdentity.value?.user_id===actor&&!locked.value)
  if(draftIdleTimer)clearTimeout(draftIdleTimer)
  draftIdleTimer=null
  draftHydrated=false
  draftRemoteKnown=false
  draftCloudConflictTimestamp=0
  let cloud=null
  try {
    const state=await api('app-state')
    if(!stillActive())return
    if (typeof state.remember_device === 'boolean') rememberDevice.value=state.remember_device
    cloud=validDraft(state.unsaved_draft) ? state.unsaved_draft : null
    draftRemoteKnown=true
  } catch(error) {
    // Keep IndexedDB usable when the user opens the PWA offline.
    flash('クラウドに接続できません。端末に保存した下書きを復元します：'+error.message)
  }
  let device=null
  try { const saved=await readDeviceDraft(); device=validDraft(saved) ? saved : null }
  catch(error) {
    if(!draftDeviceErrorShown){draftDeviceErrorShown=true;flash('端末の下書きを読み込めません：'+error.message)}
  }
  if(!stillActive())return
  const selected=draftRemoteKnown && cloud && (!device || Number(cloud.updatedAt)>Number(device.updatedAt))
    ? cloud : device
  draftCurrentSnapshot=selected
  draftCurrentSignature=draftSignature(selected)
  draftRemoteSignature=draftRemoteKnown ? draftSignature(cloud) : 'null'
  if(selected && !selected.deleted && draftCurrentSignature!=='null') {
    forms.value=selected.forms.filter(f=>f && typeof f==='object' && !Array.isArray(f)).slice(0,150)
      .map(f=>({...f,receiptImage:null,receiptFileName:''}))
    input.value=selected.input.slice(0,100000)
    entryInputMode.value=selected.mode==='scan' ? 'scan':'manual'
    draftRecoveryInfo.value=selected===device ? '端末の下書きを復元しました（画像は再選択）'
      : 'クラウドの下書きを復元しました（画像は再選択）'
  } else {
    forms.value=[];input.value='';draftRecoveryInfo.value=''
  }
  if (selected && selected !== device) {
    try { await queueDeviceDraft(selected) }
    catch(error) { if(!draftDeviceErrorShown){draftDeviceErrorShown=true;flash('端末への下書き復元に失敗しました：'+error.message)} }
  }
  await nextTick()
  if(!stillActive())return
  draftHydrated=true
  if (draftSyncInterval) clearInterval(draftSyncInterval)
  draftSyncInterval=setInterval(() => void syncDraftToD1(),DRAFT_SYNC_MS)
  document.removeEventListener('visibilitychange',onDraftVisibilityChange)
  document.addEventListener('visibilitychange',onDraftVisibilityChange)
}
async function clearLocalDraft() {
  if(!confirm('未保存の下書きを削除しますか？保存済み明細やレシート画像は残ります。'))return
  if(draftIdleTimer)clearTimeout(draftIdleTimer)
  draftIdleTimer=null
  const tombstone={updatedAt:Date.now(),deleted:true}
  try {
    await queueDeviceDraft(tombstone)
  } catch(error) {
    return flash('端末の下書きを削除できませんでした：'+error.message)
  }
  draftHydrated=false
  forms.value=[];input.value='';draftRecoveryInfo.value=''
  draftCurrentSnapshot=tombstone
  draftCurrentSignature='null'
  draftHydrated=true
  // Explicit deletion synchronizes now so the old D1 backup cannot revive.
  try {
    await queueDraftSave(null)
    draftRemoteSignature='null'
    flash('下書きを削除しました')
  } catch(error) { flash('端末の下書きを削除しました。クラウド側は次回再試行します：'+error.message) }
}
watch([forms,input,entryInputMode], () => {
  if(draftHydrated){
    void persistDraftLocally()
    scheduleDraftIdleSync()
  }
}, {deep:true})
onUnmounted(() => {
  if(draftIdleTimer)clearTimeout(draftIdleTimer)
  if (draftSyncInterval) clearInterval(draftSyncInterval)
  document.removeEventListener('visibilitychange',onDraftVisibilityChange)
})
function recognize(mode = recognitionMode.value, append = false, referenceTime = new Date(), fromImage = false) {
  recognitionMode.value = mode
  if (!input.value.trim()) return
  const selectedImport = selectedImportCard(fromImage, importPaymentSource.value, scanImportPaymentSource.value)
  // Scheduled-looking text expands into *drafts* only. Explicit review/save
  // and ordinary duplicate protections remain mandatory.
  // Natural-language expense drafts must work in 手入力 even after the user
  // previously selected レシート in the separate image-recognition tab.
  const structured = !append && entryInputMode.value === 'manual' ? parseNamedExpenseBlocks(input.value, referenceTime) : null
  if (structured?.error) return flash(structured.error)
  const repeated = parseRepeatedExpense(input.value)
  const effectiveMode = structured || repeated ? 'statement' : mode
  const parsed = structured ? structured.rows.map(row => {
    const match = classify(row.merchant, rules.value)
    return { ...row, category:match.category, suggested:match.category, keyword:match.keyword }
  }) : repeated || (effectiveMode === 'receipt' ? [parseReceipt(input.value, rules.value)] : parseEntries(input.value, rules.value, referenceTime))
  if (effectiveMode !== 'receipt') { pendingReceiptImage.value = null; pendingReceiptFileName.value = '' }
  // Recognize a *coherent* Suica history image, not isolated station strings
  // in arbitrary card statements. All guesses remain editable before saving.
  const icContext=fromImage && effectiveMode==='statement' &&
    (!selectedImport || selectedImport==='Suica')
    ? detectIcHistoryContext(parsed,paymentSources.value) : null
  const parsedForms = parsed.map(f => {
    // Apply the same rules to pasted text, statements and scanned receipts.
    // An unknown recharge is an editable transfer draft with no guessed target.
    const detectedTransfer = recognizeAssetTransfer({
      merchant: f.merchant, note: f.note, raw: f.raw, prepaidNames: prepaidSources.value
    })
    const type = detectedTransfer.isTransfer ? 'transfer'
      : effectiveMode === 'receipt' ? 'expense' : normalizedDraftType(f.type)
    // Explicitly chosen source applies to both statements AND receipts.
    const imported = selectedImport
    const receiptPayment=effectiveMode==='receipt'
      ? detectRegisteredReceiptPayment(f.raw||input.value,paymentSources.value,paymentSourceMeta.value) : ''
    // Rule > registered OCR card > default, with a user-selected card
    // remaining authoritative after an edit. Payment networks like QUICPay
    // are not standalone cards and can never silently create one.
    const recognizedPayment=effectiveMode==='receipt'
      ? (receiptPayment || (paymentSources.value.includes(f.paymentSource) ? f.paymentSource : ''))
      : (f.paymentSource || icContext?.source || '')
    const chosenPayment=type==='transfer' ? (imported||'')
      : suggestedPayment(f.merchant,recognizedPayment,type,imported)
    const icFare=!!icContext?.municipalityFares?.has(f)
    const chosenCategory=type==='transfer'?categoryDefaults.value.transfer:icFare?'交通':f.category
    const extraNote=icFare?'交通系ICの利用履歴から推定した交通費（登録前に確認）':''
    return { ...f, type, category: chosenCategory, note:[f.note,extraNote].filter(Boolean).join(' / '), transferTarget: detectedTransfer.transferTarget || f.transferTarget || '', transferDate: f.transferDate || f.date, sbiPurpose:(type==='transfer' && detectedTransfer.transferTarget==='sbi')?'auto':(f.sbiPurpose||''), paymentSource: chosenPayment, recognizedPayment, importPaymentLocked: !!imported, paymentManuallySelected: false, bindPaymentRule: false, receiptImage: effectiveMode === 'receipt' && type === 'expense' ? pendingReceiptImage.value : null, receiptFileName: effectiveMode === 'receipt' && type === 'expense' && pendingReceiptImage.value ? pendingReceiptFileName.value : '', showReceiptAttachment: effectiveMode === 'receipt', bindRule: false }
  })
  forms.value = append ? [...forms.value, ...parsedForms] : parsedForms
  // Preserve the current input tab: pasted text stays in 手入力. Only the
  // image-upload handler may switch to 画像から読み取る.
  flash(structured ? `${parsed.length}件の明細を作成しました。確認してから保存してください` : repeated ? `毎週の支出を${repeated.length}件に展開しました。日付・内容・金額を確認してから保存してください` : forms.value.length > 1 ? `${forms.value.length}件の記録を読み取りました。内容を確認して一括保存してください` : '読み取り結果を確認してください')
}
async function onImage(e, mode = 'statement') {
  // Freeze the reference at the start of upload so OCR network latency does
  // not change a relative timestamp such as 40分前 or 3時間前.
  const recognitionReference = new Date()
  const f = e.target.files[0]; e.target.value = ''
  if (!f || busy.value) return
  const stillCurrent=ownerRequestScope()
  if(!stillCurrent())return
  const updateProgress=progress=>{if(stillCurrent())busy.value='読み取り中 '+progress+'%'}
  busy.value = '画像を準備中'
  ocrEngine.value = ''
  ocrWarning.value = ''
  try {
    // On-device OCR is the free, privacy-preserving default.
    if (!aiOcrEnabled.value) {
      busy.value = '端末内OCRで読み取り中'
      const text=await ocrImage(f,updateProgress)
      if(!stillCurrent())return
      input.value=text
      ocrEngine.value = '端末内OCR'
    } else {
      try {
        busy.value = 'AIで画像を読み取り中'
        await refreshAiQuota()
        if(!stillCurrent())return
        if(aiQuota.value && aiQuota.value.remaining<=0)throw Error('本日のAI上限に達しました')
        const data = new FormData()
        // Send small or lightly colored statement dates at readable resolution.
        // This does not change the compact, device-only saved receipt copy.
        const image = await compressReceiptImage(f, 2000, 1024 * 1024)
        if(!stillCurrent())return
        data.append('image', image, image.type === 'image/jpeg' ? 'receipt.jpg' : 'receipt.webp')
        data.append('mode', mode)
        const response = await fetch('/api/ai-ocr', { method: 'POST', headers: { 'x-session': token.value }, body: data })
        if(!stillCurrent())return
        if (!response.ok) { const errorBody = await response.json().catch(() => ({})); throw new Error(errorBody.error || `AI画像認識に失敗しました（HTTP ${response.status}）`) }
        const result = await response.json()
        if(!stillCurrent())return
        await refreshAiQuota()
        if(!stillCurrent())return
        if (!result.text?.trim()) throw new Error('認識結果がありません')
        if (result.engine !== 'gemma4') throw new Error('AIの応答を確認できませんでした')
        input.value = result.text
        ocrEngine.value = 'Gemma 4'
      } catch (aiError) {
        if(!stillCurrent())return
        busy.value = '通常のOCRで読み取り中'
        try {
          const text=await ocrImage(f,updateProgress)
          if(!stillCurrent())return
          input.value=text
          ocrEngine.value = '端末内OCR'
          ocrWarning.value = 'AIが使用できないため、端末内OCRに切り替えました：' + aiError.message
        } catch {
          throw new Error('AIと端末内OCRの両方で読み取れませんでした。再試行してください')
        }
      } finally {
        // An attempt is reserved before the model call even if OCR fails.
        if(stillCurrent())await refreshAiQuota()
      }
    }
    recognitionMode.value = mode
    pendingReceiptImage.value = null
    pendingReceiptFileName.value = ''
    if (mode === 'receipt') {
      try {
        const image=await compressReceiptImage(f)
        if(!stillCurrent())return
        pendingReceiptImage.value=image
        pendingReceiptFileName.value = f.name || '読み取ったレシート'
        receiptSaveError.value = ''
      } catch {
        if(!stillCurrent())return
        receiptSaveError.value = '読み取りは成功しましたが、画像を保存用に準備できませんでした。下の「レシート画像を追加」から再選択してください。'
      }
    }
    // Do not classify a scanned receipt before saved merchant-payment rules
    // and the configured default card are available from existing D1.
    if (!paymentSettingsLoaded) await loadPaymentSettings()
    if(!stillCurrent())return
    recognize(mode, true, recognitionReference, true)
    entryInputMode.value = 'scan'
  } catch (err) {
    if(stillCurrent()){
      pendingReceiptImage.value = null; pendingReceiptFileName.value = ''
      receiptSaveError.value = '画像の準備または読み取りに失敗しました。元の写真を保管してください。'
      flash('画像の読み取りに失敗しました：' + err.message)
    }
  } finally { if(stillCurrent())busy.value = '' }
}
function addBlank(type = 'expense') {
  entryInputMode.value = 'manual'
  const now = new Date()
  const today = now.toLocaleDateString('sv-SE')
  const category = categoryDefaults.value[type] || ''
  forms.value.push({ date: today, transferDate: type === 'transfer' ? today : '', transferTarget: '', sbiPurpose: type === 'transfer' ? 'auto' : '', rewardDestination: '', time: localHHMM(now), amount: 0, type, category, paymentSource: type === 'expense' ? defaultPaymentSource.value : '', merchant: '', paymentManuallySelected: false, recognizedPayment: '', importPaymentLocked: false, bindPaymentRule: false, note: '', raw: '', suggested: category, keyword: '', bindRule: false })
}
function setEntryType(form, type) {
  if (form.type !== type) {
    if (type !== 'expense') {
      form.merchant = ''
      form.paymentSource = ''
      form.paymentManuallySelected = false
      form.bindRule = false
      form.bindPaymentRule = false
      form.receiptImage = null
      form.receiptFileName = ''
    }
    if (type !== 'transfer') form.transferTarget = ''
    if (type !== 'income') form.rewardDestination = ''
    if (type === 'income' && form.type === 'transfer') form.transferDate = ''
    if (type === 'transfer') { form.transferDate = form.transferDate || form.date; form.sbiPurpose = 'auto' }
  }
  form.type = type
  if (type === 'income') form.category = INCOME_CATEGORIES.value.includes(form.category) ? form.category : categoryDefaults.value.income
  else if (type === 'transfer') form.category = categoryDefaults.value.transfer
  else if (!categories.value.includes(form.category)) form.category = categoryDefaults.value.expense
  if (type === 'expense' && !form.paymentSource) applyMerchantPayment(form)
}
const categoryDialog = ref(false)
const categoryName = ref('')
const categoryEntryType = ref('expense')
const categoryIcon = ref('other')
const categorySaving = ref(false)
function addCategory() { categoryName.value = ''; categoryEntryType.value = 'expense'; categoryIcon.value = availableIcons.value[0]?.id || 'other'; categoryDialog.value = true }
async function saveCategory() {
  if (categorySaving.value) return
  const name = categoryName.value.trim()
  if (!name) return flash('カテゴリ名を入力してください')
  if ([...categories.value,...INCOME_CATEGORIES.value].some(c => c === name || categoryLabel(c) === name)) return flash('同じカテゴリが既にあります')
  categorySaving.value = true
  try {
    await api('categories', { method: 'POST', body: JSON.stringify({ name, icon: categoryIcon.value, entryType: categoryEntryType.value }) })
    await loadCategoryMetadata()
    categoryDialog.value = false
    flash('カテゴリを追加しました')
  } catch (e) { flash('カテゴリの追加に失敗しました：' + e.message) }
  finally { categorySaving.value = false }
}
function removeDraft(i) { forms.value.splice(i, 1) }

async function saveAll() {
  const stillCurrent=ownerRequestScope()
  if(!stillCurrent())return
  if (busy.value) return
  if (!forms.value.length) return flash('保存する記録がありません')
  if(forms.value.some(f=>f.type==='transfer'&&f.transferTarget==='family:cross-bank'))
   return flash('配偶間の資産移動は入出金として二重計上しません。保存方法を確認してください。')
  const invalidTransfer = forms.value.findIndex(f => f.type === 'transfer' && (!f.transferTarget || !/^\d{4}-\d{2}-\d{2}$/.test(f.transferDate || '')))
  if (invalidTransfer >= 0) return flash(`${invalidTransfer + 1}件目の振替先と適用日を確認してください`)
  const invalidSbiReward = forms.value.findIndex(f => f.type === 'income' && f.category === 'ポイント還元' &&
    f.rewardDestination === 'sbi' && !/^\d{4}-\d{2}-\d{2}$/.test(f.transferDate || ''))
  if (invalidSbiReward >= 0) return flash(`${invalidSbiReward + 1}件目のSBI証券への適用日を選択してください`)
  const invalid = forms.value.findIndex(f => !(Number(f.amount) > 0))
  if (invalid >= 0) return flash(`${invalid + 1}件目の金額が正しくありません。確認してください`)
  const uncertain = forms.value.filter(f => /要確認|不明瞭|読み取れません|確認してください/.test(f.note || ''))
  if (uncertain.length) return flash('金額・内容を確認し、要確認の表示を修正してください')
  // Check every month represented by the drafts, not just the currently displayed month.
  // This is an advisory check: two purchases with the same details can both be legitimate.
  const sourceForDuplicate = f => f.payment_source ??
    (f.type==='income' && f.category==='ポイント還元' && f.rewardDestination
      ? (f.rewardDestination.startsWith('credit:') ? f.rewardDestination.slice(7) : 'ポイント還元')
      : f.paymentSource || '')
  const duplicateConfirmedKeys=new Set()
  busy.value = '重複を確認中'
  try {
    const months = [...new Set(forms.value.map(f => String(f.date || '').slice(0, 7)))]
    if (months.some(m => !/^\d{4}-(0[1-9]|1[0-2])$/.test(m))) throw Error('日付を確認してください')
    const historical = (await Promise.all(months.map(fetchMonthEntries))).flat()
    if(!stillCurrent())return
    // Time differs between a manual entry and an OCR scan of the same purchase.
    // Use it for display, not as a reason to suppress a duplicate warning.
    const key = f => [f.date, Number(f.amount), String(f.merchant || '').trim(),
      sourceForDuplicate(f), f.type || 'expense'].join('|')
    const seen = new Set()
    const known = new Set(historical.map(key))
    const possibleDuplicates = forms.value.filter(f => {
      const k = key(f)
      const ownRetry = f.clientRequestId && historical.some(e => e.client_request_id === f.clientRequestId)
      const duplicate = !ownRetry && (seen.has(k) || known.has(k))
      seen.add(k)
      return duplicate
    })
    if (possibleDuplicates.length) {
      if (!confirm(`対象月の既存明細と同じ日付・金額・店名・支払方法の候補が${possibleDuplicates.length}件あります。別の取引なら保存できます。続行しますか？`)) {
        busy.value = ''
        return
      }
      for (const candidate of possibleDuplicates) duplicateConfirmedKeys.add(key(candidate))
    }
  } catch (e) {
    if(!stillCurrent())return
    busy.value = ''
    return flash('重複確認ができないため、保存を中止しました：' + e.message)
  }
  busy.value = 'saving'
  let saved = 0
  let ruleFailures = 0
  let receiptImageWarning = ''
  receiptSaveError.value = ''
  try {
    // Remove each successfully saved draft immediately so retry never resubmits it.
    while (forms.value.length) {
      if(!stillCurrent())return
      const f = forms.value[0]
      // Retain one stable ID across retries (including "saved on server, reply lost").
      if (!f.clientRequestId) f.clientRequestId = crypto.randomUUID()
      // Persist the idempotency key before network submission. A lost response
      // followed by an app restart must replay the same key, not insert twice.
      const persistedSnapshot = await persistFinancialDraftBeforePost({
        hydrated:draftHydrated, snapshot:snapshotDraft(), persist:queueDeviceDraft
      })
      // The cookie may have been replaced while IndexedDB committed this
      // original draft. Keep its recovery copy, but never submit it under a
      // later login or remove that login's newly entered drafts.
      if(!stillCurrent())return
      draftCurrentSnapshot=persistedSnapshot
      draftCurrentSignature=draftSignature(persistedSnapshot)
      const result = await api('entries', { method: 'POST', body: JSON.stringify({
        ...f, amount: Number(f.amount), duplicatePolicy:'check',
        // Approval applies only to flagged rows, not the whole import batch.
        allowDuplicate:duplicateConfirmedKeys.has([f.date,Number(f.amount),String(f.merchant||'').trim(),
          sourceForDuplicate(f),f.type||'expense'].join('|'))
      }) })
      if(!stillCurrent())return
      const receiptBlob = f.type === 'expense' ? f.receiptImage : null
      if (receiptBlob) {
        try { await persistReceipt(result?.id, receiptBlob) }
        catch {
          if(!stillCurrent())return
          queueReceiptRetry(result?.id,receiptBlob,{date:f.date}); receiptImageWarning = ' レシート画像の送信が保留中です。'; receiptSaveError.value = '記帳は保存済みです。画像のみ再送できます。アプリを閉じる前に再送するか、元の写真を保管してください。'
        }
      }
      if(!stillCurrent())return
      if (forms.value.length === 1) pendingReceiptImage.value = null
      forms.value.shift()
      // Save each successful row removal locally before another request or app close.
      await nextTick()
      if(!stillCurrent())return
      await persistDraftLocally()
      if(!stillCurrent())return
      saved++
      if (f.bindPaymentRule && f.type === 'expense' && f.merchant?.trim().length >= 2 && f.paymentSource) {
        try { await api('merchant-payment-rules', { method: 'POST', body: JSON.stringify({ keyword: f.merchant.trim(), paymentSource: f.paymentSource }) }) }
        catch { ruleFailures++ }
      }
      if(!stillCurrent())return
      if (f.bindRule && f.merchant && f.merchant.trim().length >= 2) {
        try {
          await api('rules', { method: 'POST', body: JSON.stringify({ keyword: f.merchant.trim(), category: f.category }) })
        } catch { ruleFailures++ }
      }
    }
    if(!stillCurrent())return
    input.value = ''
    flash(`${saved}件の記録を保存しました${ruleFailures ? '（分類ルールの保存に一部失敗しました）' : ''}${receiptImageWarning}`)
  } catch (e) {
    if(stillCurrent())flash(`${saved}件を保存しました。未保存の${forms.value.length}件は入力欄に残っています：${e.message}`)
  } finally {
    // A completed or rejected request from an old login must not refresh the
    // new page, clear its busy indicator, or write an empty draft tombstone.
    if(!stillCurrent())return
    if (saved > 0) {
      ledgerRevision.value++ // Also invalidate partial-success imports.
      await nextTick()
      if(!stillCurrent())return
      await persistDraftLocally()
      if(!stillCurrent())return
      void syncDraftToD1() // Explicit commit may clear obsolete cloud drafts immediately.
    }
    try { const nextRules=await api('rules');if(stillCurrent())rules.value=nextRules } catch { /* Keep existing rules when temporarily offline. */ }
    if(!stillCurrent())return
    try { await loadPaymentSettings() } catch {}
    if(!stillCurrent())return
    await Promise.allSettled([load(), loadYear(), loadTransfers()])
    if(stillCurrent())busy.value = ''
  }
}
const ledgerRevision = ref(0)
const pendingEntryIds = ref(new Set())
const editSaving = ref(false)
async function remove(id,visibleSnapshot=null) {
  const targetEntry = visibleSnapshot ||
    entries.value.find(entry => Number(entry.id) === Number(id)) ||
    detailSourceEntries.value.find(entry => Number(entry.id) === Number(id))
  if(!targetEntry)return flash('明細を再読み込みしてから削除してください')
  const operatedDate = targetEntry.date?.slice(0, 10)
  if (pendingEntryIds.value.has(id)) return
  const recurringEntry = targetEntry?.type === 'expense' &&
    /^recurring_[a-zA-Z0-9]+_\d{6}(?:\d{2})?$/.test(targetEntry?.client_request_id || '')
  const deletePrompt = recurringEntry
    ? 'この固定費の明細をゴミ箱に移動し、今回の記帳を対象外にしますか？次回以降の予定には影響しません。'
    : 'この記録をゴミ箱に移動しますか？後から復元できます。'
  if (!confirm(deletePrompt)) return
  pendingEntryIds.value = new Set([...pendingEntryIds.value, id])
  try {
    // Family-approved entries have a D1 write guard and MUST go through the
    // owner-only shared-entry CAS endpoint, not legacy DELETE entries/:id.
    // The same page is reused by both household accounts; the member route
    // remains HomeFlow approval only in family-ledger-context.js.
    let removal=null
    let sharedRemoved=false
    if(familyIdentity.value?.role==='owner'){
      const lookupResponse=await fetch('/api/family-finance/shared-entries?entry_id='+
        encodeURIComponent(String(id)),{credentials:'same-origin',cache:'no-store'})
      const lookup=await lookupResponse.json().catch(()=>({}))
      if(!lookupResponse.ok||lookup.ok!==true)
        throw Error('共有記録の削除先を確認できませんでした。再読込してください')
      const target=lookup.action
      if(target){
        if(target.state!=='active')
          throw Error('この共有明細はすでに削除されています。再読込してください')
        const response=await fetch('/api/family-finance/shared-entries/'+
          encodeURIComponent(target.resource_id),{
          method:'DELETE',credentials:'same-origin',cache:'no-store',
          headers:{'content-type':'application/json'},
          body:JSON.stringify({
            expected_user_id:familyIdentity.value.user_id,
            expected_version:target.version
          })
        })
        const receipt=await response.json().catch(()=>({}))
        if(!response.ok||!sharedDeleteConfirmed(receipt,id,target.version))
          throw Error(receipt.code||'共有記録の削除結果を確認できませんでした')
        sharedRemoved=true
      }
    }
    if(!sharedRemoved){
      const expected=Object.fromEntries(
        ['date','time','amount','category','merchant','note','raw','type','transfer_target','transfer_applied','transfer_date','client_request_id','payment_source']
          .map(k=>[k,targetEntry[k]??null]))
      removal=await api('entries/' + id, {
        method:'DELETE',headers:{'x-confirm-delete':String(id)},
        body:JSON.stringify({expected})
      })
    }
    ledgerRevision.value++
    // Keep the original local receipt image under the same ledger entry ID.
    // Restoring from trash reuses that ID, so the photo remains retrievable.
    if (Number(viewedReceiptId.value) === Number(id)) closeReceipt()
    preserveOperatedDay.value = operatedDate || ''
    await Promise.allSettled([load(), refreshDetailSource(), loadYear(), loadTransfers()])
    flash(removal?.skippedRecurring ? '固定費を削除し、今回の記帳を対象外にしました' : '記録をゴミ箱に移動しました（レシート画像も保持）')
  } catch (error) { flash('削除に失敗しました：' + error.message) }
  finally { const next = new Set(pendingEntryIds.value); next.delete(id); pendingEntryIds.value = next }
}
function startEdit(entry) {
  editReceiptImage.value = null
  editReceiptVersion.value = null
  editReceiptFileName.value = ''
  const viewerId=familyIdentity.value?.user_id
  const foreignSource=isAnotherMembersPayment(entry,viewerId)
  const foreignTarget=!!entry.transfer_target_account_owner_user_id&&
   entry.transfer_target_account_owner_user_id!==viewerId
  const foreignCreator=!!entry.shared_record_creator_user_id&&
   entry.shared_record_creator_user_id!==viewerId
  editingEntry.value = {
    // Send an immutable snapshot for optimistic concurrency in D1.
    expected: Object.fromEntries(['date','time','amount','category','merchant','note','raw','type','transfer_target','transfer_date','payment_source']
      .map(key=>[key,entry[key]??null])),
    id: entry.id, date: entry.date, time: entry.time || '',
    amount: Number(entry.amount), type: ['income', 'transfer'].includes(entry.type) ? entry.type : 'expense',
    transferTarget: entry.transfer_target || '', transferDisplay:ledgerTransferTargetLabel(entry),
    transferReadOnly:foreignSource||foreignTarget||foreignCreator,
    transferSourceReadOnly:foreignSource,
    rewardDestination: entry.type==='income' && entry.category==='ポイント還元' ? (entry.transfer_target || '') : '',
    rewardDisplay:ledgerTransferTargetLabel(entry),rewardReadOnly:foreignSource||foreignTarget||foreignCreator,
    transferDate: entry.transfer_date || (entry.type === 'transfer' ? entry.date : ''),
    category: entry.category || '日用品', paymentSource: entry.payment_source || '',
    paymentReadOnly:foreignSource,
    // The administrator can still edit own legacy names after a settings
    // deletion. A foreign account always remains visible but read-only.
    isOwnRecorded:!foreignSource&&!foreignCreator,
    allowUnlistedAccountEdit:!foreignSource&&!foreignTarget&&!foreignCreator,
    paymentDisplay:entry.type==='expense'
     ?(entry.payment_source_display || (!entry.payment_source?'現金':entry.payment_source))
     :ledgerTransferSourceLabel(entry),
    merchant: entry.merchant || '',
    note: entry.note || '', raw: entry.raw || ''
  }
}
function cancelEdit() { if (!editSaving.value) { editingEntry.value = null; editReceiptImage.value = null; editReceiptVersion.value = null; editReceiptFileName.value = '' } }
async function saveEdit() {
  const e = editingEntry.value
  if (!e || editSaving.value) return
  // Record how many rows the user already loaded before async refresh resets pagination.
  const beforeEditList = { visibleCount: visibleEntryCount.value, annualCounts: { ...annualVisibleCounts.value } }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || !(Number(e.amount) > 0)) {
    flash('日付と金額を確認してください')
    return
  }
  if (e.type === 'transfer' && (!e.transferTarget || !/^\d{4}-\d{2}-\d{2}$/.test(e.transferDate || ''))) {
    flash('振替先と適用日を確認してください')
    return
  }
  if (e.type === 'income' && e.category === 'ポイント還元' && e.rewardDestination === 'sbi' &&
      !/^\d{4}-\d{2}-\d{2}$/.test(e.transferDate || '')) {
    flash('SBI証券への適用日を選択してください')
    return
  }
  editSaving.value = true
  let entryCommitted=false
  try {
    // An approved household row is protected by the immutable shared-entry
    // registry. Original editor must use its owner-scoped audited CAS route;
    // the generic entries/:id endpoint is blocked by the D1 write guard.
    let sharedEdited = false
    if (familyIdentity.value?.role === 'owner') {
      const lookupResponse = await fetch('/api/family-finance/shared-entries?entry_id=' +
        encodeURIComponent(String(e.id)), { credentials:'same-origin', cache:'no-store' })
      const lookup = await lookupResponse.json().catch(()=>({}))
      if (!lookupResponse.ok || lookup.ok !== true)
        throw Error('共有記録の更新先を確認できませんでした。再読込してください')
      const target = lookup.action
      if (target && target.state === 'active') {
        if (editReceiptImage.value)
          throw Error('共有記録の画像は家庭共有明細の添付機能で更新してください')
        const entry = sharedEntryFromEditor(e)
        if (sameSharedEditValues(entry,target.entry))
          throw Error('変更内容がありません。編集内容を確認してください')
        const response = await fetch('/api/family-finance/shared-entries/' +
          encodeURIComponent(target.resource_id), {
          method: 'PUT', credentials:'same-origin', cache:'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expected_user_id: familyIdentity.value.user_id,
            expected_version: target.version, entry })
        })
        const receipt = await response.json().catch(()=>({}))
        if (!sharedEditConfirmed(entry,receipt,target.version)){
          if (receipt.code==='SHARED_ENTRY_NO_CHANGES')
            throw Error('変更内容がありません。編集内容を確認してください')
          if (!response.ok || receipt.ok !== true)
            throw Error(receipt.code || '共有記録の変更を確認できませんでした')
          throw Error('保存した値が記帳結果と一致しません。再読込してください')
        }
        sharedEdited = true
      }
    }
    if (!sharedEdited) {
      await api('entries/' + e.id, {
        method: 'PUT',
        body: JSON.stringify({ ...e, amount: Number(e.amount) })
      })
    }
    entryCommitted=true
    ledgerRevision.value++
    if (editReceiptImage.value) {
      try { await persistReceipt(e.id, editReceiptImage.value, true, editReceiptVersion.value); editReceiptImage.value = null; editReceiptVersion.value = null }
      catch { queueReceiptRetry(e.id,editReceiptImage.value,{replace:true,expectedVersion:editReceiptVersion.value,date:e.date}); editReceiptImage.value=null; editReceiptVersion.value=null; receiptSaveError.value = '記録は更新済みです。画像のみ再送できます。元の写真を保管してください。' }
    }
    const editedDay = e.date.slice(0, 10)
    const destinationMonth = editedEntryMonth(e.date)
    // Keep the user's active calendar day and filters. If the edited date
    // moves, follow that record instead of unexpectedly showing all entries.
    const returnDay = selectedDay.value ? editedDay : ''
    const returnCalendarExpanded = calendarExpanded.value
    editListReturn.value = {
      ...beforeEditList, month: destinationMonth || month.value, selectedDay: returnDay,
      type: entryTypeFilter.value, detail: JSON.stringify(detailFilter.value),
      prepaid: JSON.stringify(prepaidHistoryFilter.value)
    }
    preserveOperatedDay.value = editedDay
    lastEditedDay.value = editedDay
    lastEditedEntryId.value = e.id
    editingEntry.value = null
    if (destinationMonth && destinationMonth !== month.value && detailFilter.value?.period !== 'card-bill') {
      pendingEditMonthReturn = { month: destinationMonth, selectedDay: returnDay, calendarExpanded: returnCalendarExpanded }
      month.value = destinationMonth
    } else if (returnDay) {
      selectedDay.value = returnDay
    }
    flash(receiptSaveError.value || '記録を更新しました')
    await load()
    await refreshDetailSource()
    await loadYear()
    await loadTransfers()
    await nextTick()
    // A later fetch can also trigger the watcher, so both paths restore the
    // same scoped page count without revealing data from a different filter.
    restoreEditedListPagination()
    // The editor can also be opened directly from the monthly full list.
    // Scroll to the edited transaction after refresh, without requiring a day click.
    if (!returnDay && entryTypeFilter.value === 'all') await focusLastEditedDayInAll()
  } catch (err) {
    flash(entryCommitted
      ? '記録の変更は保存済みです。画面の更新だけが失敗しました。明細を再読み込みしてください：'+err.message
      : '更新に失敗しました：'+err.message)
  }
  finally { editSaving.value = false }
}

const pendingTransfers = ref([])
const transferLoading = ref(false)
const transferDue = item => String(item.transfer_date || item.date) <= new Date().toLocaleDateString('sv-SE')
async function loadTransfers() {
  const actor=familyIdentity.value?.user_id
  transferLoading.value = true
  try {
    // Page visits are read-only; the scheduled Worker applies due transfers.
    const nextTransfers=await api('transfers')
    if(!actor||(familyIdentity.value?.user_id===actor&&!locked.value))
      pendingTransfers.value=nextTransfers
  } catch (e) { flash('振替予定を読み込めませんでした：' + e.message) }
  finally { transferLoading.value = false }
}
// Future-dated entries can already have a bank withdrawal; only ledger posting is pending.
const transferStatus = item => Number(item.transfer_applied) === 1 ? '記帳反映済み' : (String(item.transfer_date || item.date) > new Date().toLocaleDateString('sv-SE') ? '期日待ち' : '未処理')
const transferStatusClass = item => Number(item.transfer_applied) === 1 ? 'transfer-done' : 'transfer-waiting'
const transferActionId = ref(null)
async function retryTransfer(item) {
  if (transferActionId.value !== null) return
  transferActionId.value = item.id
  try {
    await api('transfers/' + item.id, { method: 'POST' })
    await loadTransfers()
        flash('資産移動を処理しました')
  } catch (e) { flash('処理に失敗しました：' + e.message) }
  finally { transferActionId.value = null }
}
async function dismissTransferReminder(item) {
  if (transferActionId.value !== null) return
  transferActionId.value = item.id
  try {
    await api('transfers/' + item.id + '/dismiss', { method: 'POST' })
    pendingTransfers.value = pendingTransfers.value.filter(row => row.id !== item.id)
    flash('振替予定の表示を閉じました')
  } catch (e) { flash('表示の更新に失敗しました：' + e.message) }
  finally { transferActionId.value = null }
}


const maxCat = computed(() => Math.max(1, ...(stats.value?.byCategory || []).map(c => c.amount)))
const maxDay = computed(() => Math.max(1, ...(stats.value?.byDay || []).map(c => c.amount)))
const categoryRows = computed(() => [...(stats.value?.byCategory || [])].sort((a, b) => b.amount - a.amount))
const pieGradient = (rows, colors, selected) => {
  const total = rows.reduce((sum, row) => sum + Math.max(0, Number(row.amount) || 0), 0)
  if (!total) return 'conic-gradient(var(--line) 0deg 360deg)'
  let cursor = 0
  return 'conic-gradient(' + rows.map((row, i) => {
    const start = cursor
    cursor += Math.max(0, Number(row.amount) || 0) / total * 360
    const color = colors[i % colors.length]
    return (selected && row.category !== selected ? `color-mix(in srgb, ${color} 42%, var(--card))` : color) + ' ' + start + 'deg ' + cursor + 'deg'
  }).join(', ') + ')'
}
const expensePalette = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)', 'var(--chart-7)', 'var(--chart-8)', 'var(--chart-9)', 'var(--chart-10)']
const selectedDonut = ref({ month: '', year: '' })
const donutRows = period => period === 'month' ? categoryRows.value : (annualStats.value?.byCategory || [])
const donutSelected = period => donutRows(period).find(c => c.category === selectedDonut.value[period]) || donutRows(period)[0] || null
const donutTotal = period => donutRows(period).reduce((n, c) => n + Number(c.amount || 0), 0)
const donutPercent = period => donutSelected(period) && donutTotal(period) ? (Number(donutSelected(period).amount) / donutTotal(period) * 100).toFixed(1) : '0.0'
const chooseDonut = (period, category) => { selectedDonut.value = { ...selectedDonut.value, [period]: category } }
const selectDonutSlice = (event, period) => {
  const rows = donutRows(period)
  const total = donutTotal(period)
  if (!total) return
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.clientX - rect.left - rect.width / 2
  const y = event.clientY - rect.top - rect.height / 2
  const radius = Math.hypot(x, y)
  if (radius < rect.width * 0.345 || radius > rect.width * 0.5) return
  const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360
  let cumulative = 0
  for (const row of rows) {
    cumulative += Math.max(0, Number(row.amount) || 0) / total * 360
    if (angle <= cumulative + 0.000001) { chooseDonut(period, row.category); return }
  }
}
const monthlyCategoryPie = computed(() => pieGradient(categoryRows.value, expensePalette, donutSelected('month')?.category))
const annualExpensePie = computed(() => pieGradient(annualStats.value?.byCategory || [], expensePalette, donutSelected('year')?.category))

async function openDuplicateDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  clearDetailFilter()
  entryTypeFilter.value = 'all'
  const targetMonth = date.slice(0, 7)
  if (month.value !== targetMonth) {
    month.value = targetMonth
    // The month watcher resets the selected day and calendar view.
    await nextTick()
  }
  calendarExpanded.value = true
  selectedDay.value = date
  tab.value = 'list'
  await load()
}
const selectedDay = ref('')
const entryTypeFilter = ref('all')
const calendarExpanded = ref(false)
const swipedEntryId = ref(null)
const swipedReceiptId = ref(null)
const filteredEntries = computed(() => entries.value.filter(e => String(e.date || '').startsWith(month.value) && (!selectedDay.value || String(e.date || '').slice(0, 10) === selectedDay.value)))
const detailFilter = ref(null)
const prepaidHistoryFilter = ref(null)
// Match legacy unsourced point rewards only when paired with an actual points-wallet
// transfer. The monthly drilldown must agree with the server's monthly totals.
const matchingLegacyPointCredits = computed(() => matchedUnassignedPointIncomeIds(entries.value))
// Histories are scoped to one actual prepaid card, never all transport cards.
const matchesPrepaidHistory = entry => matchesPrepaidHistoryEntry(entry,
  prepaidHistoryFilter.value ? {...prepaidHistoryFilter.value,reportingMonth:month.value,
    matchedUnassignedPointIncomeIds:matchingLegacyPointCredits.value} : null)
async function openPrepaidHistoryDetails(cardName,kind) {
  if (paymentSourceMeta.value[cardName]?.source_type !== 'prepaid' || !['charge','usage'].includes(kind)) return
  editListReturn.value = null
  detailRequestId++
  detailLoading.value = false
  detailFilter.value = null
  detailSourceEntries.value = []
  selectedDay.value = ''
  visibleEntryCount.value = 20
  calendarExpanded.value = false
  preserveOperatedDay.value = ''
  const source=paymentSourceMeta.value[cardName]
  prepaidHistoryFilter.value = {
    card:cardName, kind, openingDate:source?.opening_date||'',
    openingEntryId:Number(source?.opening_entry_id||0)
  }
  entryTypeFilter.value = 'all' // Charge history includes point-reward income as well as transfers.
  const targetMonth = currentMonth()
  const changedMonth = month.value !== targetMonth
  month.value = targetMonth
  tab.value = 'list'
  if (!changedMonth) await load()
}
const paymentMethodMatches = (entry, method) => matchesPaymentStatMethod(entry, method, paymentSourceMeta.value)
async function openPaymentMethodDetails(method, period) {
  if (!paymentSettingsLoaded) await loadPaymentSettings()
  await openCategoryDetails('', 'all', period, method)
}
const detailSourceEntries = ref([])
const detailLoading = ref(false)
let detailRequestId = 0
const visibleEntryCount = ref(20)
const listPageSize = 20
// Preserve user-expanded list pages across a successful entry edit, but only
// in the same month/day/filter. Explicit navigation still resets pagination.
const editListReturn = ref(null)
function editedListContextMatches() {
  const saved = editListReturn.value
  return !!saved && saved.month === month.value && saved.selectedDay === selectedDay.value
    && saved.type === entryTypeFilter.value
    && saved.detail === JSON.stringify(detailFilter.value)
    && saved.prepaid === JSON.stringify(prepaidHistoryFilter.value)
}
function restoreEditedListPagination() {
  if (!editedListContextMatches()) return false
  const saved = editListReturn.value
  visibleEntryCount.value = Math.max(visibleEntryCount.value, saved.visibleCount)
  annualVisibleCounts.value = { ...saved.annualCounts }
  return true
}
const entryMatchesType = entry => entryTypeFilter.value === 'all' ||
  (entryTypeFilter.value === 'income' && entry.type === 'income') ||
  (entryTypeFilter.value === 'expense' && entry.type !== 'income' && entry.type !== 'transfer') ||
  (entryTypeFilter.value === 'transfer' && entry.type === 'transfer')
const displayEntries = computed(() => {
  const source = detailFilter.value ? detailSourceEntries.value : filteredEntries.value
  const narrowed = detailFilter.value?.period === 'card-bill'
    ? source.filter(entry => isCardBilledEntry(entry, detailFilter.value, detailFilter.value.cardName))
    : detailFilter.value
      ? source.filter(entry => detailFilter.value.paymentMethod ? paymentMethodMatches(entry,detailFilter.value.paymentMethod) : detailFilter.value.type === 'transfer' ? entry.type === 'transfer' : entry.category === detailFilter.value.category && (detailFilter.value.type === 'income' ? entry.type === 'income' : entry.type !== 'income' && entry.type !== 'transfer'))
      : source
  return narrowed.filter(entryMatchesType).filter(matchesPrepaidHistory).filter(entry => !selectedDay.value || String(entry.date || '').slice(0, 10) === selectedDay.value)
})
// "すべて" still means the full monthly ledger. Automatically reveal the
// last-edited day without reapplying the calendar's single-day filter.
async function focusLastEditedDayInAll() {
  const day = lastEditedDay.value
  const current = month.value
  const stillShowingAll = () => tab.value === 'list' && entryTypeFilter.value === 'all'
    && !selectedDay.value && !detailFilter.value && !prepaidHistoryFilter.value
    && month.value === current && lastEditedDay.value === day
  if (!day || !day.startsWith(current + '-') || !stillShowingAll()) return
  await nextTick() // let the filter reset and deep displayEntries watcher finish
  if (!stillShowingAll()) return
  const needed = countThroughEditedDay(sortedDisplayEntries.value, day, listPageSize)
  if (!needed) return // edited entry is not present in this month's results
  visibleEntryCount.value = Math.max(visibleEntryCount.value, needed)
  await nextTick() // render all intervening groups before targeting the day
  if (!stillShowingAll()) return
  expandedEntryDays.value = new Set([day])
  await nextTick()
  if (!stillShowingAll()) return
  const editedEntry = Number(lastEditedEntryId.value)
  const target = (Number.isSafeInteger(editedEntry) && editedEntry > 0
    ? document.querySelector(`.day-group-list [data-ledger-entry-id="${editedEntry}"]`) : null)
    || document.querySelector(`.day-group-list [data-ledger-day="${day}"]`)
  target?.scrollIntoView({ behavior: 'auto', block: 'center' })
}
function setEntryTypeFilter(value) {
  editListReturn.value = null
  prepaidHistoryFilter.value = null
  detailRequestId++
  detailLoading.value = false
  entryTypeFilter.value = value
  detailFilter.value = null
  detailSourceEntries.value = []
  selectedDay.value = ''
  visibleEntryCount.value = 20
  if (value === 'all') void focusLastEditedDayInAll()
}
const sortedDisplayEntries = computed(() => [...displayEntries.value].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.time || '').localeCompare(String(a.time || ''))))
const annualDetailMode = computed(() => detailFilter.value?.period === 'year')
const pagedEntries = computed(() => sortedDisplayEntries.value.slice(0, visibleEntryCount.value))
const expandedMonth = ref('')
const annualVisibleCounts = ref({})
const annualMonthGroups = computed(() => groupAnnualEntries(sortedDisplayEntries.value, annualVisibleCounts.value, listPageSize, entryTypeFilter.value))
const paymentMethodAnnualTotals = computed(() => {
  const totals = new Map()
  if (!detailFilter.value?.paymentMethod) return totals
  for (const entry of sortedDisplayEntries.value) {
    const period = String(entry.date||'').slice(0,7)
    totals.set(period,(totals.get(period)||0)+Number(entry.amount||0))
  }
  return totals
})
function loadMoreAnnualEntries(group) {
  annualVisibleCounts.value = { ...annualVisibleCounts.value, [group.month]: Math.min(group.count, group.items.length + listPageSize) }
  if (editedListContextMatches()) editListReturn.value.annualCounts = { ...annualVisibleCounts.value }
}
watch(annualMonthGroups, groups => {
  if (annualDetailMode.value && !groups.some(g => g.month === expandedMonth.value)) expandedMonth.value = groups[0]?.month || ''
})
function loadMoreEntries() {
  visibleEntryCount.value = Math.min(sortedDisplayEntries.value.length, visibleEntryCount.value + listPageSize)
  if (editedListContextMatches()) editListReturn.value.visibleCount = visibleEntryCount.value
}
const expandedEntryDays = ref(new Set())
const preserveOperatedDay = ref('')
const lastEditedDay = ref('')
const lastEditedEntryId = ref(null)
const groupedPagedEntries = computed(() => {
  // Use every matching row for each day's headline, not just the first 20 visible rows.
  const fullDays = new Map()
  for (const entry of sortedDisplayEntries.value) {
    const day = String(entry.date || '').slice(0, 10)
    if (!fullDays.has(day)) fullDays.set(day, [])
    fullDays.get(day).push(entry)
  }
  const totalsByDay = new Map()
  for (const [day, all] of fullDays) {
    // Billing usage sums charges and card-funded transfers as positive amounts.
    const total = detailFilter.value?.period === 'card-bill' || detailFilter.value?.paymentMethod
      ? all.reduce((sum, entry) => sum + (detailFilter.value?.period === 'card-bill' ? cardBilledAmount(entry) : Number(entry.amount || 0)), 0)
      : ledgerEntriesTotal(all, entryTypeFilter.value)
    totalsByDay.set(day, { count: all.length, total })
  }
  const groups = new Map()
  for (const entry of pagedEntries.value) {
    const day = String(entry.date || '').slice(0, 10)
    if (!groups.has(day)) groups.set(day, { date: day, items: [], ...totalsByDay.get(day) })
    groups.get(day).items.push(entry)
  }
  return [...groups.values()]
})
function toggleEntryDay(date) {
  expandedEntryDays.value = expandedEntryDays.value.has(date) ? new Set() : new Set([date])
}
watch([displayEntries, detailFilter, selectedDay], () => {
  const restored = editedListContextMatches() ? editListReturn.value : null
  annualVisibleCounts.value = restored ? { ...restored.annualCounts } : {}
  visibleEntryCount.value = restored ? Math.max(20, restored.visibleCount) : 20
  const days = [...new Set(displayEntries.value.map(entry => String(entry.date || '').slice(0, 10)).filter(Boolean))].sort((a, b) => b.localeCompare(a))
  const today = new Date().toLocaleDateString('sv-SE')
  const operatedDay = preserveOperatedDay.value
  const defaultDay = operatedDay && days.includes(operatedDay) ? operatedDay : (detailFilter.value ? days[0] : (days.includes(today) ? today : days[0]))
  expandedEntryDays.value = new Set(defaultDay ? [defaultDay] : [])
  if (operatedDay && days.includes(operatedDay)) {
    const index = sortedDisplayEntries.value.findIndex(entry => String(entry.date || '').slice(0, 10) === operatedDay)
    visibleEntryCount.value = Math.max(visibleEntryCount.value, 20, index + 1)
  }
  if (!operatedDay || days.includes(operatedDay)) preserveOperatedDay.value = ''
}, { deep: true })
watch(visibleEntryCount, () => {
  const days = groupedPagedEntries.value.map(group => group.date)
  if (days.length && !days.some(day => expandedEntryDays.value.has(day))) expandedEntryDays.value = new Set([days[0]])
})
async function fetchCardBillDetailRows(filter) {
  if (!filter || filter.period !== 'card-bill') return []
  // The statement period may start in the previous calendar month, so a
  // single month of ledger entries would silently omit valid card charges.
  const billingMonths = [...new Set([filter.start.slice(0, 7), filter.end.slice(0, 7)])]
  const pages = await Promise.all(billingMonths.map(fetchMonthEntries))
  return pages.flat().filter(entry => isCardBilledEntry(entry, filter, filter.cardName))
}
async function fetchPeriodDetailRows(period, requestId = null) {
  if (period === 'card-bill') return fetchCardBillDetailRows(detailFilter.value)
  if (period !== 'year') return fetchMonthEntries(month.value)
  const year = selectedYear.value
  const rows = []
  let cursor = 0
  for (;;) {
    if (requestId !== null && requestId !== detailRequestId) return []
    const page = await api('entries?year=' + year + '&cursor=' + cursor)
    if (!Array.isArray(page)) throw new Error('年間明細の形式が正しくありません')
    for (const entry of page) {
      if (!Number.isSafeInteger(Number(entry.id)) || Number(entry.id) <= cursor) throw Error('明細の順序が変更されました')
      cursor = Number(entry.id)
      rows.push(entry)
    }
    if (page.length < 500) break
  }
  return rows
}
async function openCardBillDetails(details) {
  const name = typeof details?.name === 'string' ? details.name : ''
  const start = String(details?.start || '')
  const end = String(details?.end || '')
  const closingMonth = String(details?.month || '')
  if (paymentSourceMeta.value[name]?.source_type !== 'standard' ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(closingMonth) ||
      !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(start) ||
      !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(end) ||
      start > end || end.slice(0, 7) !== closingMonth) {
    flash('カードと請求期間を確認してください')
    return
  }
  editListReturn.value = null
  // When changing months, let the month watcher clear any previous category
  // filter before installing the new cross-month billing-period filter.
  if (month.value !== closingMonth) {
    month.value = closingMonth
    await nextTick()
  }
  prepaidHistoryFilter.value = null
  entryTypeFilter.value = 'all' // card-funded asset transfers count as card usage
  selectedDay.value = ''
  calendarExpanded.value = false
  detailSourceEntries.value = []
  visibleEntryCount.value = 20
  preserveOperatedDay.value = ''
  detailFilter.value = { period: 'card-bill', type: 'card-bill', cardName: name, start, end, billMonth: closingMonth }
  tab.value = 'list'
  detailLoading.value = true
  const requestId = ++detailRequestId
  try {
    const rows = await fetchCardBillDetailRows(detailFilter.value)
    if (requestId === detailRequestId) { detailSourceEntries.value = rows; void refreshReceiptImageIds() }
  } catch (e) {
    if (requestId === detailRequestId) flash('カード明細の読み込みに失敗しました：' + e.message)
  } finally {
    if (requestId === detailRequestId) detailLoading.value = false
  }
}
async function openCategoryDetails(category, type, period, paymentMethod = '', preserveEditContext = false) {
  if (!preserveEditContext) editListReturn.value = null
  prepaidHistoryFilter.value = null
  detailFilter.value = { category, type, period, paymentMethod }
  entryTypeFilter.value = paymentMethod ? 'all' : type === 'transfer' ? 'transfer' : type
  selectedDay.value = ''
  detailSourceEntries.value = []
  visibleEntryCount.value = 20
  tab.value = 'list'
  detailLoading.value = true
  const requestId = ++detailRequestId
  try {
    const rows = await fetchPeriodDetailRows(period, requestId)
    if (requestId === detailRequestId) { detailSourceEntries.value = rows; void refreshReceiptImageIds() }
  } catch (e) {
    if (requestId === detailRequestId) flash('明細の読み込みに失敗しました：' + e.message)
  } finally {
    if (requestId === detailRequestId) detailLoading.value = false
  }
}
async function refreshDetailSource() {
  const filter = detailFilter.value
  if (!filter) return
  try {
    const requestId = detailRequestId
    const rows = await fetchPeriodDetailRows(filter.period, requestId)
    if (requestId === detailRequestId && filter === detailFilter.value) {
      detailSourceEntries.value = rows
      void refreshReceiptImageIds()
    }
  } catch (e) { flash('明細の再読み込みに失敗しました：' + e.message) }
}
function clearDetailFilter() {
  editListReturn.value = null
  if (prepaidHistoryFilter.value) entryTypeFilter.value = 'all'
  prepaidHistoryFilter.value = null
  detailRequestId++
  detailLoading.value = false
  detailFilter.value = null
  detailSourceEntries.value = []
  visibleEntryCount.value = 20
}
const dayRows = computed(() => [...(stats.value?.byDay || [])].sort((a, b) => a.date.localeCompare(b.date)))
let touchStartX = 0
let touchStartY = 0
let suppressRowClick = false
const calendarEntries = computed(() => {
  const source = detailFilter.value ? detailSourceEntries.value : entries.value
  return source.filter(entryMatchesType).filter(matchesPrepaidHistory).filter(entry => !detailFilter.value || (
    detailFilter.value.paymentMethod ? paymentMethodMatches(entry,detailFilter.value.paymentMethod) :
    detailFilter.value.type === 'transfer' ? entry.type === 'transfer' :
    entry.category === detailFilter.value.category && (detailFilter.value.type === 'income' ? entry.type === 'income' : entry.type !== 'income' && entry.type !== 'transfer')
  )).filter(entry => String(entry.date || '').startsWith(month.value))
})
const calendarDays = computed(() => {
  const [year, monthNumber] = month.value.split('-').map(Number)
  const daysInMonth = new Date(year, monthNumber, 0).getDate()
  const firstDayOffset = sundayFirstOffset(year, monthNumber - 1)
  const amounts = new Map(), expenses = new Map(), incomes = new Map(), entryCounts = new Map()
  // Use the same signed totals as the full day heading. Transfers are not spending in "all".
  for (const entry of calendarEntries.value) {
    const key = String(entry.date || '').slice(0, 10)
    const amount = Number(entry.amount || 0)
    amounts.set(key, (amounts.get(key) || 0) + ledgerEntryAmount(entry, entryTypeFilter.value))
    entryCounts.set(key, (entryCounts.get(key) || 0) + 1)
    if (entry.type === 'expense' || !entry.type) expenses.set(key, (expenses.get(key) || 0) + amount)
    if (entry.type === 'income') incomes.set(key, (incomes.get(key) || 0) + amount)
  }
  const maxExpense=Math.max(0,...expenses.values()),maxIncome=Math.max(0,...incomes.values())
  const topTransferDates = peakTransferDates(calendarEntries.value)
  const today=liveNow.value.toLocaleDateString('sv-SE')
  const days = Array.from({ length: firstDayOffset }, (_, i) => ({ key: `blank-${i}`, blank: true }))
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${year}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    days.push({ key: date, date, day, amount: amounts.get(date) || 0, hasEntries: entryCounts.has(date),
      isToday:date===today, topExpense:maxExpense>0 && expenses.get(date)===maxExpense,
      topIncome:maxIncome>0 && incomes.get(date)===maxIncome,
      topTransfer:topTransferDates.has(date), blank:false })
  }
  while (days.length % 7) days.push({ key: `blank-end-${days.length}`, blank: true })
  return days
})
const visibleCalendarDays = computed(() => {
  if (calendarExpanded.value) return calendarDays.value
  const today = liveNow.value.toLocaleDateString('sv-SE')
  const target = today.startsWith(month.value) ? today : (selectedDay.value.startsWith(month.value) ? selectedDay.value : calendarDays.value.find(day => !day.blank)?.date)
  const index = calendarDays.value.findIndex(day => day.date === target)
  const start = Math.max(0, Math.floor(Math.max(0, index) / 7) * 7)
  return calendarDays.value.slice(start, start + 7)
})
function openLedgerFromNav() {
  editListReturn.value = null
  prepaidHistoryFilter.value = null
  detailFilter.value = null
  entryTypeFilter.value = 'all'
  selectedDay.value = ''
  detailSourceEntries.value = []
  calendarExpanded.value = false
  visibleEntryCount.value = 20
  preserveOperatedDay.value = ''
  tab.value = 'list'
}

function toggleDay(date) {
  editListReturn.value = null
  if (selectedDay.value === date) selectedDay.value = ''
  else selectedDay.value = date
  visibleEntryCount.value = 20
  swipedEntryId.value = null; swipedReceiptId.value = null
}
function startSwipe(event) {
  if (event.touches?.length !== 1) return
  touchStartX = event.touches[0].clientX
  touchStartY = event.touches[0].clientY
}
function endSwipe(event, id) {
  if (!event.changedTouches?.length) return
  const dx = event.changedTouches[0].clientX - touchStartX
  const dy = event.changedTouches[0].clientY - touchStartY
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.25) {
    swipedEntryId.value = dx < 0 ? id : null
    swipedReceiptId.value = null
    suppressRowClick = true
    setTimeout(() => { suppressRowClick = false }, 350)
  }
}
function handleEntryClick(entry) {
  if (suppressRowClick) return
  if (swipedEntryId.value === entry.id || swipedReceiptId.value === entry.id) {
    swipedEntryId.value = null; swipedReceiptId.value = null
    return
  }
  swipedEntryId.value = null; swipedReceiptId.value = null
  startEdit(entry)
}
// Monthly statistics use the same Sunday–Saturday weeks as the Japanese calendar.
const weekRows = computed(() => {
  const [year, monthNumber] = month.value.split('-').map(Number)
  const monthStart = new Date(year, monthNumber - 1, 1)
  const monthEnd = new Date(year, monthNumber, 0)
  const groups = new Map()
  for (const day of dayRows.value) {
    const date = new Date(day.date + 'T12:00:00')
    const sunday = startOfSundayWeek(date)
    const key = sunday.toLocaleDateString('sv-SE')
    const current = groups.get(key) || { start: key, end: '', amount: 0, days: 0 }
    current.amount += Number(day.amount || 0)
    current.days += 1
    groups.set(key, current)
  }
  const weeks = []
  const cursor = startOfSundayWeek(monthStart)
  while (cursor <= monthEnd) {
    const sunday = new Date(cursor)
    const saturday = new Date(cursor)
    saturday.setDate(saturday.getDate() + 6)
    const clippedStart = sunday < monthStart ? monthStart : sunday
    const clippedEnd = saturday > monthEnd ? monthEnd : saturday
    const key = sunday.toLocaleDateString('sv-SE')
    const group = groups.get(key)
    weeks.push({
      key,
      label: `${clippedStart.getMonth() + 1}/${clippedStart.getDate()}–${clippedEnd.getMonth() + 1}/${clippedEnd.getDate()}`,
      amount: group?.amount || 0,
      days: group?.days || 0
    })
    cursor.setDate(cursor.getDate() + 7)
  }
  return weeks
})
const maxWeek = computed(() => Math.max(1, ...weekRows.value.map(w => w.amount)))
const liveNow = ref(new Date())
const japanToday = computed(() => japanTodayKey(liveNow.value))
const monthlyDayTypeAverages = computed(() => {
  const [year, monthNumber] = month.value.split('-').map(Number)
  const lastDay = String(new Date(year, monthNumber, 0).getDate()).padStart(2, '0')
  return spendingAveragesByDayType(stats.value?.byDay, month.value + '-01', month.value + '-' + lastDay, japanToday.value)
})
// The right-hand monthly metric counts only actual spending days, independently
// from the weekday/holiday averages that include all elapsed calendar days.
const averageDailySummary = computed(() => {
  const [year, monthNumber] = month.value.split('-').map(Number)
  const lastDay = String(new Date(year, monthNumber, 0).getDate()).padStart(2, '0')
  return spendingAverageOnExpenseDays(
    stats.value?.byDay, month.value + '-01', month.value + '-' + lastDay, japanToday.value,
  )
})
const averageDaily = computed(() => averageDailySummary.value.average)
const annualDayTypeAverages = computed(() => spendingAveragesByDayType(
  annualStats.value?.byDay,
  selectedYear.value + '-01-01',
  selectedYear.value + '-12-31',
  japanToday.value,
  { recordedMonthsOnly: true },
))
let clockTimer = null
const todayLabel = computed(() => {
  const d=liveNow.value, pad=n=>String(n).padStart(2,'0')
  return `${d.getFullYear()}年${pad(d.getMonth()+1)}月${pad(d.getDate())}日 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})
const liveClockIso = computed(() => {
  const d=liveNow.value, pad=n=>String(n).padStart(2,'0')
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})
onMounted(() => { liveNow.value = new Date(); clockTimer = setInterval(() => { liveNow.value = new Date() }, 1000) })
onUnmounted(() => {
  if (clockTimer) clearInterval(clockTimer)
  window.removeEventListener('online',onConnectionRestored)
  document.removeEventListener('visibilitychange',onHomeflowForeground)
})
const monthLabel = computed(() => {
  const [y, m] = month.value.split('-')
  return `${y}年${Number(m)}月`
})
const yearMonthRows = computed(() => {
  const expenses = new Map((annualStats.value?.byMonth || []).map(item => [item.month, Number(item.amount)]))
  const incomes = new Map((annualStats.value?.incomeByMonth || []).map(item => [item.month, Number(item.amount)]))
  return Array.from({ length: 12 }, (_, i) => {
    const key = `${selectedYear.value}-${String(i + 1).padStart(2, '0')}`
    return { month: key, label: `${i + 1}月`, amount: expenses.get(key) || 0, income: incomes.get(key) || 0 }
  })
})
const expenseTrendPoints = computed(() => {
  const max = Math.max(1, ...yearMonthRows.value.map(item => item.amount))
  return yearMonthRows.value.map((item, i) => ({ ...item, x: 16 + i * 26.18, y: 108 - item.amount / max * 82 }))
})
const expenseTrendLine = computed(() => expenseTrendPoints.value.map(point => `${point.x},${point.y}`).join(' '))
const expenseTrendArea = computed(() => expenseTrendPoints.value.length
  ? `16,108 ${expenseTrendLine.value} 304,108`
  : '')
const incomeTrendPoints = computed(() => {
  const max = Math.max(1, ...yearMonthRows.value.map(item => item.income))
  return yearMonthRows.value.map((item, i) => ({ ...item, x: 16 + i * 26.18, y: 108 - item.income / max * 82 }))
})
const incomeTrendLine = computed(() => incomeTrendPoints.value.map(point => `${point.x},${point.y}`).join(' '))
const ratioTrendPoints = computed(() => yearMonthRows.value.map((item, i) => {
  const ratio = item.income > 0 ? item.amount / item.income : null
  return { ...item, ratio, x: 16 + i * 26.18, y: ratio === null ? null : 108 - Math.min(1.5, ratio) / 1.5 * 82 }
}))
const ratioTrendSegments = computed(() => {
  const segments = []
  let segment = []
  for (const point of ratioTrendPoints.value) {
    if (point.ratio === null) {
      if (segment.length > 1) segments.push(segment.map(p => p.x + ',' + p.y).join(' '))
      segment = []
    } else segment.push(point)
  }
  if (segment.length > 1) segments.push(segment.map(p => p.x + ',' + p.y).join(' '))
  return segments
})
const incomeTrendMax = computed(() => Math.max(0, ...yearMonthRows.value.map(item => item.income)))
const highestIncomeMonth = computed(() => yearMonthRows.value.reduce((best, item) => item.income > best.income ? item : best, { month: '', label: 'データなし', income: 0 }))
const highestRatioMonth = computed(() => highestSpendingRatioMonth(ratioTrendPoints.value))
const ratioTrendMax = computed(() => highestRatioMonth.value?.ratio ?? 0)
const maxYearMonth = computed(() => Math.max(1, ...yearMonthRows.value.map(item => item.amount)))
const highestSpendMonth = computed(() => yearMonthRows.value.reduce((best, item) => item.amount > best.amount ? item : best, { month: '', label: 'データなし', amount: 0 }))
const annualAverageSummary = computed(() => annualExpenseAverageByRecordedMonth(annualStats.value, selectedYear.value))
const annualIncomeCategories = computed(() => (annualStats.value?.incomeByCategory || [])
  .map(item => ({ category: item.category || '其他收入', amount: Number(item.amount || 0) }))
  .sort((a, b) => b.amount - a.amount))
const maxAnnualIncomeCategory = computed(() => Math.max(1, ...annualIncomeCategories.value.map(item => item.amount)))
function openMonthDetails(point, type) {
  if (!point?.month || !['income', 'expense'].includes(type)) return
  prepaidHistoryFilter.value = null
  detailRequestId++
  detailLoading.value = false
  detailFilter.value = null
  detailSourceEntries.value = []
  selectedDay.value = ''
  calendarExpanded.value = false
  entryTypeFilter.value = type
  if (month.value !== point.month) {
    entries.value = []
    month.value = point.month
  } else if (!entries.value.length) {
    load()
  }
  tab.value = 'list'
}
function selectRatioMonth(point) {
  // Tapping the currently selected month again closes its breakdown.
  selectedRatioMonth.value = selectedRatioMonth.value === point.month ? '' : point.month
}
const selectedRatioMonthRow = computed(() => yearMonthRows.value.find(item => item.month === selectedRatioMonth.value) || null)
const selectedRatio = computed(() => selectedRatioMonthRow.value && selectedRatioMonthRow.value.income > 0 ? selectedRatioMonthRow.value.amount / selectedRatioMonthRow.value.income : null)
const monthlyRatio = computed(() => Number(stats.value?.income || 0) > 0 ? Number(stats.value?.total || 0) / Number(stats.value.income) : null)
const annualRatio = computed(() => Number(annualStats.value?.income || 0) > 0 ? Number(annualStats.value?.total || 0) / Number(annualStats.value.income) : null)
const pigState = ratio => ratio === null ? 'empty' : ratio >= 1 ? 'broken' : ratio >= .8 ? 'sweating' : 'happy'
// Statistical illustrations are bundled local assets; do not rely on image CDNs.
const puppyExpression = ratio => ratio >= 1 ? puppyCrying : puppyWorried
function puppyFallback(event) { event.target.onerror = null; event.target.src = puppyWorried }
const pigLabel = ratio => ratio === null ? 'お財布、収入の登場を待機中…🪙' : ratio >= 1 ? 'お財布が大泣き！収入より使ってるよ💸' : ratio >= .8 ? 'ちょっと使いすぎ？お財布に汗が…💦' : 'お財布、ごきげん♪ この調子！'
const ratioLabel = ratio => ratio === null ? '収入データなし' : Math.round(ratio * 100) + '%'

// All page links share these same reactive refs and navigation handlers.
// Child page components never create separate ledger selection state.
// The owner's original ledger must reflect a spouse's approved shared write
// without requiring an iPhone PWA restart. Probe one scoped aggregate, not a
// full ledger read, and reload only when the immutable shared registry changes.
let ownerLedgerRevision='',ownerLedgerProbeBusy=false,ownerLedgerTimer=null
async function pollOwnerLedgerRevision(){
 if(ownerLedgerProbeBusy||document.visibilityState!=='visible'||
  familyIdentity.value?.role!=='owner'||!['list','stat','investments','finance'].includes(tab.value)||editSaving.value)return
 const actor=familyIdentity.value.user_id
 ownerLedgerProbeBusy=true
 try{
  const response=await fetch('/api/family-finance/shared-entries?view=revision',{
   credentials:'same-origin',cache:'no-store'})
  const result=await response.json().catch(()=>({}))
  if(!response.ok||result.ok!==true||typeof result.revision!=='string'||
   actor!==familyIdentity.value?.user_id)return
  if(ownerLedgerRevision&&ownerLedgerRevision!==result.revision){
   ownerLedgerRevision=result.revision
   ledgerRevision.value++
   await load()
   await loadYear()
  }else ownerLedgerRevision=result.revision
 }catch{/* Keep the on-screen list until a later foreground probe succeeds. */}
 finally{ownerLedgerProbeBusy=false}
}
watch(()=>familyIdentity.value?.user_id,()=>{
  ownerLedgerRevision=''
  householdReceiptIndex.value=new Map()
  void refreshReceiptImageIds()
})
onMounted(()=>{
 ownerLedgerTimer=setInterval(()=>{void pollOwnerLedgerRevision()},20000)
 document.addEventListener('visibilitychange',pollOwnerLedgerRevision)
})
onUnmounted(()=>{
 if(ownerLedgerTimer)clearInterval(ownerLedgerTimer)
 document.removeEventListener('visibilitychange',pollOwnerLedgerRevision)
})
provide('kakeibo-page-context', { tab, cardSettingsRequest, openCardSettingsFromWallet, statsPeriod, themes, storedTheme, theme, setTheme, currentMonth, month, resetMonth, selectedYear, annualStats, selectedRatioMonth, rules, input, ocrEngine, forms, paymentSources, paymentClosingDays, paymentSourceMeta, transferDestinations, rewardDestinations, updatePaymentSources, defaultPaymentSource, merchantPaymentRules, customCategoryRules, importPaymentSource, scanImportPaymentSource, paymentSettingsLoaded, paymentSettingsLoading, loadPaymentSettings, suggestedPayment, applyMerchantPayment, manualPayment, refreshMerchantRules, setDefaultPaymentSource, pendingReceiptImage, pendingReceiptFileName, editReceiptImage, editReceiptFileName, receiptSaveError, selectDraftReceipt, selectEditReceipt, persistReceipt, receiptImageIds, receiptIndexWarning, canDeleteReceipt, viewedReceiptUrl, viewedReceiptId, refreshReceiptImageIds, viewReceipt, closeReceipt, removeReceiptImage, onReceiptImagesCleared, receiptMigrationInfo, migrateReceiptsNow, editingEntry, INCOME_CATEGORIES, categoryIcons, categoryDisplayNames, availableIcons, categoryIconPath, categoryLabel, loadCategoryMetadata, rememberDevice, token, locked, signIn, logout, loginPromise, rejectedSession, ensureLogin, unlock, api, yen, formatLedgerTotal, flashTimer, flash, pageLoadError, annualLoadError, loadedMonth, loadedYear, fetchMonthEntries, loadRequestId, load, yearRequestId, loadYear, recognitionMode, entryInputMode, aiOcrEnabled, aiQuota, refreshAiQuota, setAiOcrEnabled, draftRecoveryInfo, DRAFT_KEY, clearLocalDraft, recognize, onImage, addBlank, setEntryType, categoryDialog, categoryName, categoryIcon, categorySaving, addCategory, saveCategory, removeDraft, saveAll, ledgerRevision, pendingEntryIds, editSaving, remove, startEdit, cancelEdit, saveEdit, pendingTransfers, transferLoading, transferDue, loadTransfers, transferStatus, transferStatusClass, transferActionId, retryTransfer, dismissTransferReminder, maxCat, maxDay, categoryRows, pieGradient, expensePalette, selectedDonut, donutRows, donutSelected, donutTotal, donutPercent, chooseDonut, selectDonutSlice, monthlyCategoryPie, annualExpensePie, openDuplicateDate, openCardBillDetails, selectedDay, entryTypeFilter, calendarExpanded, swipedEntryId, swipedReceiptId, filteredEntries, detailFilter, prepaidHistoryFilter, openPrepaidHistoryDetails, paymentMethodMatches, openPaymentMethodDetails, detailSourceEntries, detailLoading, detailRequestId, visibleEntryCount, listPageSize, entryMatchesType, displayEntries, setEntryTypeFilter, sortedDisplayEntries, annualDetailMode, pagedEntries, expandedMonth, annualVisibleCounts, annualMonthGroups, paymentMethodAnnualTotals, loadMoreAnnualEntries, loadMoreEntries, expandedEntryDays, preserveOperatedDay, groupedPagedEntries, toggleEntryDay, fetchPeriodDetailRows, openCategoryDetails, refreshDetailSource, clearDetailFilter, dayRows, touchStartX, touchStartY, suppressRowClick, calendarEntries, calendarDays, visibleCalendarDays, openLedgerFromNav, toggleDay, startSwipe, endSwipe, handleEntryClick, weekRows, maxWeek, averageDaily, averageDailySummary, monthlyDayTypeAverages, annualDayTypeAverages, liveNow, clockTimer, todayLabel, liveClockIso, monthLabel, yearMonthRows, expenseTrendPoints, expenseTrendLine, expenseTrendArea, incomeTrendPoints, incomeTrendLine, ratioTrendPoints, ratioTrendSegments, incomeTrendMax, highestIncomeMonth, ratioTrendMax, highestRatioMonth, maxYearMonth, highestSpendMonth, annualAverageSummary, annualIncomeCategories, maxAnnualIncomeCategory, openMonthDetails, selectRatioMonth, selectedRatioMonthRow, selectedRatio, monthlyRatio, annualRatio, pigState, puppyExpression, puppyFallback, pigLabel, ratioLabel, entries, stats, categories, msg, ocrWarning, busy })
const originalManagementBindings=computed(()=>({
 cardSettingsRequest:cardSettingsRequest.value,
 paymentSourceMeta:paymentSourceMeta.value,
 ledgerRevision:ledgerRevision.value,
 api, categories:categories.value,
 categoryDisplayNames:categoryDisplayNames.value,
 paymentSources:paymentSources.value,
 paymentClosingDays:paymentClosingDays.value,
 defaultPaymentSource:defaultPaymentSource.value,
 merchantPaymentRules:merchantPaymentRules.value,
 categoryRules:customCategoryRules.value,
 onReceiptImagesCleared:onReceiptImagesCleared,
 onReceiptImagesRemoved:onReceiptImagesRemoved,
 onReceiptImagesUpdated:refreshReceiptImageIds,
 onMerchantRulesChanged:refreshMerchantRules,
 onSetDefaultPaymentSource:setDefaultPaymentSource,
 onSettingsChanged:loadPaymentSettings,
 onUpdatePaymentSources:updatePaymentSources,
 onPaymentSettingsRefresh:loadPaymentSettings,
 onOpenDuplicate:openDuplicateDate,
 onOpenCardBillDetails:openCardBillDetails,
 onLedgerUpdated:()=>{ledgerRevision.value++;void load();void loadYear()}
}))

provide('kakeibo-entry-input', {
 liveClockIso,todayLabel,addCategory,busy,categoryDialog,categorySaving,saveCategory,
 categoryEntryType,categoryName,categoryIcon,availableIcons,input,entryInputMode,
 recognitionMode,importPaymentSource,importPaymentOptions,recognize,
 aiOcrEnabled,aiQuota,scanImportPaymentSource,ocrEngine,ocrWarning,
 setAiOcrEnabled,forms,draftRecoveryInfo,clearLocalDraft,removeDraft,
 rewardDestinations,transferDestinations,categories,INCOME_CATEGORIES,
 paymentSources,categoryLabel,selectDraftReceipt,pendingReceiptImage,
 pendingReceiptFileName,receiptSaveError,setEntryType,applyMerchantPayment,
 manualPayment,onImage,addBlank,saveAll,
 receiptEnabled:computed(()=>true),allowedTypes:computed(()=>['expense','income','transfer']),
 paymentChoices:computed(()=>[]),allowSbiTransfer:true
})
</script>

<template>
  <GlobalToast />
  <MobileLoginSheet :open="loginSheetOpen" :busy="loginSheetBusy" :error="loginSheetError"
    @submit="submitLoginSheet" @cancel="cancelLoginSheet" />
  <main v-if="identityBootstrapping" :class="`theme-${theme}`" aria-busy="true">
    <!-- Never display private amounts, cached identity or finance actions before /me. -->
    <div class="homeflow-boot-shell" role="status" aria-label="HomeFlow のログイン状態を確認中">
      <div class="homeflow-boot-header"><span class="homeflow-boot-brand">家計簿</span><span class="homeflow-boot-pulse" aria-hidden="true"></span></div>
      <div class="homeflow-boot-card" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="homeflow-boot-card homeflow-boot-card-small" aria-hidden="true"><span></span><span></span></div>
      <div class="homeflow-boot-bottom" aria-hidden="true"><span>明細</span><span>統計</span><span>資産</span><span>管理</span></div>
      <p>HomeFlow のログイン状態を確認中…</p>
    </div>
  </main>
  <main v-else-if="locked" :class="`theme-${theme}`">
    <FamilyFinanceAccess v-if="!familyIdentity&&!serverLogoutPending" identity-only
      :skip-initial-check="ssoBootstrapChecked"
      @identity-change="onFamilyIdentityChange" />
    <FamilyMemberWorkspace v-if="familyIdentity?.role==='member'"
      :key="familyIdentity.user_id" :user="familyIdentity" :theme="theme" :themes="themes"
      @theme-change="setTheme" @logout="logoutFamilyMember" />
    <div v-else class="empty-state"><strong>ログアウトしました</strong>
    <p v-if="serverLogoutPending" role="alert">サーバー側のログアウトはまだ確認できません。通信回復後に再試行します。</p>
    <button v-if="serverLogoutPending" type="button" class="button-secondary" @click="completeServerLogout()">サーバーのログアウトを再確認</button>
    <p>HomeFlow でログインしてください。旧アクセスコードでの通常ログインは終了しました。</p></div>
   </main>
  <main v-else :class="`theme-${theme}`">
    <div v-if="receiptSaveError || pendingReceiptUploads.length || pendingReceiptMarkers.length" role="alert" class="receipt-error-banner">
      <span>{{ receiptSaveError || (pendingReceiptMarkers.length
        ? '画像未保存の記録が'+pendingReceiptMarkers.length+'件あります。元の写真を再添付してください（端末に画像は保存していません）。'
        : '未送信のレシート画像があります。元の写真を保管してください。') }}</span>
      <button v-if="pendingReceiptUploads.length" type="button" :disabled="receiptRetryBusy"
        @click="retryPendingReceipts">{{ receiptRetryBusy ? '送信中…' : '画像を再送（'+pendingReceiptUploads.length+'件）' }}</button>
      <button v-else-if="pendingReceiptMarkers.length" type="button" @click="openPendingReceiptMonth">該当する記録を確認</button>
      <button v-else type="button" @click="receiptSaveError = ''" aria-label="通知を閉じる">×</button>
    </div>
    <div v-if="(tab === 'list' || (tab === 'stat' && statsPeriod === 'month')) && pageLoadError" class="panel" role="alert"><span>{{pageLoadError}}</span> <button type="button" class="button-secondary" @click="load">再読み込み</button></div>
    <div v-if="tab === 'stat' && statsPeriod === 'year' && annualLoadError" class="panel" role="alert"><span>{{annualLoadError}}</span> <button type="button" class="button-secondary" @click="loadYear">再読み込み</button></div>

    <OriginalKakeiboPages :identity="familyIdentity" :theme="theme" :themes="themes"
      :active-tab="tab" :management-bindings="originalManagementBindings"
      @update:active-tab="tab=$event" @theme-change="setTheme" @logout="logout"
      @ledger-open="openLedgerFromNav"/>

  </main>
</template>

<style>
.homeflow-boot-shell{width:min(100%,650px);margin:0 auto;padding:18px 15px 100px;display:grid;gap:15px;color:var(--ink)}
.homeflow-boot-header{display:flex;justify-content:space-between;align-items:center;padding:5px 2px;font-size:18px}
.homeflow-boot-pulse{width:18px;height:18px;border-radius:50%;border:2px solid var(--line);border-top-color:var(--blue);animation:homeflow-boot-spin .9s linear infinite}
.homeflow-boot-card{background:var(--card);border:1px solid var(--line);border-radius:16px;min-height:140px;padding:20px;display:grid;gap:17px;align-content:center}
.homeflow-boot-card-small{min-height:90px}
.homeflow-boot-card span{height:14px;width:60%;border-radius:10px;background:var(--line);opacity:.8}
.homeflow-boot-card span:nth-child(2){width:88%}
.homeflow-boot-card span:nth-child(3){width:42%}
.homeflow-boot-bottom{position:fixed;bottom:0;left:0;right:0;padding:15px 12px calc(15px + env(safe-area-inset-bottom,0px));display:flex;justify-content:space-around;background:var(--card);border-top:1px solid var(--line);color:var(--muted);font-size:12px}
.homeflow-boot-shell>p{text-align:center;color:var(--muted);font-size:12px;margin:0}
@keyframes homeflow-boot-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.homeflow-boot-pulse{animation:none}}
:root{font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP","PingFang SC",system-ui,sans-serif;color:#473d46;background:#fff8f5;font-synthesis:none;text-rendering:optimizeLegibility;--ink:#473d46;--muted:#8c7e88;--line:#f3e5e8;--blue:#d96f91;--blue-dark:#bd5376;--paper:#fff8f5;--card:#fff;--teal:#68a995}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(ellipse at 12% 0%,#fff0e8 0,transparent 32%),radial-gradient(ellipse at 95% 18%,#fff0f5 0,transparent 30%),var(--paper);color:var(--ink);font-size:15px;line-height:1.5;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit}
button{cursor:pointer;-webkit-tap-highlight-color:transparent}
button:disabled{opacity:.45;cursor:not-allowed}
main{width:min(100%,560px);min-height:100dvh;margin:0 auto;padding:calc(12px + env(safe-area-inset-top)) 18px calc(104px + env(safe-area-inset-bottom));background:var(--paper);color:var(--ink);transition:background .2s,color .2s}
/* Keep long pages, especially annual statistics, vertically scrollable on iOS/PWA. */
html,body,#app{min-height:100%;height:auto;overflow-y:auto;-webkit-overflow-scrolling:touch}
main{height:auto;overflow:visible}
.annual-page{display:block;min-height:0;overflow:visible;padding-bottom:18px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0 24px}
.brand{display:flex;align-items:center;min-width:0}
.brand-wordmark{display:block;width:clamp(120px,35vw,170px);height:auto;max-width:100%;object-fit:contain;flex:none}
input,select,textarea{width:100%;min-width:0;border:1px solid #e0e6ed;border-radius:11px;background:#fff;color:var(--ink);padding:11px 12px;outline:none;transition:border-color .15s,box-shadow .15s}
input:focus,select:focus,textarea:focus{border-color:#8da9e8;box-shadow:0 0 0 3px #315fbd18}
.month{width:142px;padding:9px 8px;font-size:12px;font-weight:650;background:#fff}
.page-section{animation:appear .18s ease-out}@keyframes appear{from{opacity:.6;transform:translateY(3px)}to{opacity:1;transform:translateY(0)}}
.page-heading{display:flex;align-items:center;justify-content:space-between;margin:0 0 18px}.today-date{font-size:12px;font-weight:750;color:var(--muted);white-space:nowrap;padding:8px 0 8px 8px}.topbar-period{display:flex;align-items:center;gap:5px}.period-reset{flex:none;padding:8px 9px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--muted);font-size:11px;font-weight:750;white-space:nowrap}.topbar-year-wrap{display:flex;align-items:center;gap:3px;padding:0 8px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--muted);font-size:12px;font-weight:750}.topbar-year{width:58px;min-width:0;padding:9px 0;border:0;background:transparent;font-size:13px;font-weight:750;text-align:right;appearance:textfield;-moz-appearance:textfield}.topbar-year::-webkit-inner-spin-button,.topbar-year::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}.eyebrow{font-size:10px;font-weight:800;letter-spacing:.15em;color:var(--blue);margin:0 0 4px}.page-heading h1{font-size:27px;line-height:1.2;letter-spacing:-.045em;margin:0;font-weight:800}.heading-subtitle{font-size:12px;color:var(--muted);margin:7px 0 0}.heading-icon{display:grid;place-items:center;width:43px;height:43px;border-radius:15px;background:#e9efff;color:var(--blue);font-size:25px;font-weight:500}
.panel,.entry-card,.stats-card,.metric-card{background:var(--card);border:1px solid #edf0f4;border-radius:18px;box-shadow:0 5px 20px #24354b08}
.capture-panel{padding:16px}.field-label{display:block;font-size:13px;font-weight:750;margin-bottom:9px}
textarea{resize:vertical;min-height:116px;line-height:1.65;font-size:14px;background:#fbfcfe;border-color:#e8edf3}
.action-row{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:12px}
.button-primary,.button-secondary{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:45px;border-radius:12px;padding:11px 14px;font-size:13px;font-weight:750;border:1px solid transparent}
.button-primary{background:var(--blue);color:#fff;box-shadow:0 4px 9px #315fbd20}.button-primary:active{background:var(--blue-dark)}
.button-secondary{background:#f1f5ff;color:var(--blue);border-color:#e2eaff}
.upload-button{display:flex;cursor:pointer}
.microcopy{font-size:11px;color:#929cab;margin:12px 0 0}.manage-category{min-height:38px;padding:8px 10px;font-size:12px;white-space:nowrap}.bind-rule{display:flex;align-items:flex-start;gap:8px;padding:10px 11px;border:1px solid #dce7ff;background:#f7f9ff;border-radius:11px;color:#315fbd;font-size:12px}.bind-rule input{width:17px;height:17px;flex:none;margin:1px 0 0;accent-color:#315fbd}.bind-rule span{flex:1}.progress-wrap{display:flex;align-items:center;gap:8px;margin-top:12px;color:var(--blue);font-size:12px}.spinner{width:14px;height:14px;border:2px solid #dce6ff;border-top-color:var(--blue);border-radius:50%;animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.draft-heading{display:flex;align-items:center;justify-content:space-between;margin:24px 2px 10px}.draft-heading h2{font-size:17px;margin:0}.draft-heading p{font-size:12px;color:var(--muted);margin:3px 0 0}.count-pill{background:#e7f5f2;color:#11796f;padding:6px 10px;border-radius:99px;font-size:12px;font-weight:800}
.entry-card{padding:15px;margin-top:11px;display:grid;gap:13px}.entry-card-heading{display:flex;align-items:center;gap:9px;min-width:0}.entry-card-heading strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;font-size:14px}.entry-number{display:grid;place-items:center;flex:none;width:30px;height:30px;background:#eef2ff;color:var(--blue);border-radius:10px;font-size:11px;font-weight:800}
.icon-button{border:0;background:transparent;color:#9ba5b2;display:grid;place-items:center;width:30px;height:30px;border-radius:9px;font-size:23px;padding:0;flex:none}.icon-button:active{background:#f1f3f6}.form-field{display:grid;gap:6px;min-width:0}.form-field>span{font-size:11px;color:#7c8795;font-weight:650}.form-field input,.form-field select{font-size:13px;padding:10px;border-radius:10px}.amount-warning{margin:-4px 0 2px;color:#b45309;font-size:12px;font-weight:700}.amount-input-wrap{display:flex;align-items:center;gap:8px;padding:0 12px;border:1px solid #e0e6ed;border-radius:12px;background:#fbfcff}.amount-input-wrap>span{font-size:18px;color:var(--blue);font-weight:800}.amount-input-wrap input{border:0;box-shadow:none;background:transparent;padding:11px 0;font-size:26px;font-weight:800;letter-spacing:-.04em;color:var(--ink)}.field-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.batch-actions{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:9px;margin-top:14px;align-items:stretch}.batch-actions button,.batch-actions .upload-button{width:100%;min-width:0;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center}
.summary-strip{display:flex;justify-content:space-between;align-items:center;margin:-3px 0 12px;color:var(--muted);font-size:12px}.summary-strip strong{color:#536174;font-weight:700}
.month-calendar{margin:0 0 14px;padding:14px 12px 12px;background:#fff;border:1px solid #f3e2e7;border-radius:18px;box-shadow:0 5px 20px #a75d740a}.calendar-heading{display:flex;align-items:center;justify-content:space-between;margin:0 3px 12px}.calendar-heading strong{font-size:14px;font-weight:850}.calendar-reset{border:0;background:#fff0f4;color:#b95478;border-radius:9px;padding:6px 9px;font-size:11px;font-weight:750}.calendar-weekdays,.calendar-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}.calendar-weekdays{margin-bottom:5px}.calendar-weekdays span{text-align:center;font-size:10px;color:#9b8790;font-weight:750;padding:3px 0}.calendar-day{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:4px;min-width:0;min-height:54px;padding:6px 1px 4px;border:1px solid transparent;border-radius:10px;background:#fff9fa;color:#55464b}.calendar-day:disabled{background:transparent}.calendar-day-number{font-size:12px;font-weight:750;line-height:1.1}.calendar-day small{display:block;max-width:100%;font-size:8px;line-height:1.1;color:#bd6b88;font-variant-numeric:tabular-nums;white-space:nowrap;letter-spacing:-.04em}.calendar-day .calendar-no-spend{color:#d7cbd0}.calendar-day.calendar-has-spend{background:#fff0f4;border-color:#f8dce5}.calendar-day.calendar-selected{background:#d96f91;border-color:#d96f91;color:#fff;box-shadow:0 3px 8px #d96f9128}.calendar-day.calendar-selected small{color:#fff}.calendar-day:active:not(:disabled){transform:scale(.96)}.ledger{list-style:none;margin:0;padding:3px 14px;background:#fff;border:1px solid #edf0f4;border-radius:17px;box-shadow:0 5px 20px #24354b08}.ledger li{position:relative;overflow:hidden;border-bottom:1px solid #eff2f6;min-width:0}.ledger li:last-child{border-bottom:0}.ledger-row-content{position:relative;z-index:1;display:flex;align-items:center;gap:11px;padding:13px 0;background:#fff;min-width:0;transition:transform .2s ease;cursor:pointer;touch-action:pan-y}.ledger li.swiped-open .ledger-row-content{transform:translateX(-68px)}.swipe-delete{position:absolute;top:0;right:0;bottom:0;width:64px;border:0;border-radius:10px;background:#e86e86;color:#fff;font-size:12px;font-weight:800;letter-spacing:.02em}.filtered-empty{margin-bottom:10px}.category-dot{display:grid;place-items:center;flex:none;width:39px;height:39px;border-radius:13px;background:#edf2ff;color:#315fbd;font-size:14px;font-weight:800}.cat-2{background:#e8f7f2;color:#16836f}.cat-3{background:#fff2df;color:#b87518}.cat-4{background:#f3eaff;color:#8755bd}.cat-5{background:#e8f5fb;color:#267da0}.cat-6{background:#ffecef;color:#c45569}.cat-7{background:#fff0e5;color:#bd6c39}.cat-8{background:#fcebdc;color:#a65b2a}.cat-9{background:#eef1f5;color:#667384}.ledger-info{min-width:0;flex:1}.ledger-info b{display:block;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ledger-info small{display:block;color:var(--muted);font-size:11px;margin-top:3px}.ledger-amount{font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}.delete-button{font-size:20px;width:24px}
.hero-total{position:relative;overflow:hidden;background:linear-gradient(130deg,#315fbd 0%,#284d9b 100%);border-radius:21px;padding:22px 21px 18px;color:#fff;box-shadow:0 10px 24px #315fbd24}.hero-total:after{content:"";position:absolute;width:155px;height:155px;border:1px solid #ffffff1c;border-radius:50%;right:-38px;top:-74px;box-shadow:0 0 0 22px #ffffff08,0 0 0 45px #ffffff06}.hero-total>span{display:block;font-size:12px;color:#dbe5ff}.hero-total>strong{display:block;font-size:clamp(29px,8vw,39px);line-height:1.25;letter-spacing:-.045em;margin:8px 0 15px;font-variant-numeric:tabular-nums}.hero-footer{display:flex;align-items:center;gap:7px;font-size:11px;color:#dbe5ff}.hero-dot{width:6px;height:6px;border-radius:50%;background:#76e0c1}
.metric-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:11px 0 19px}.metric-card{padding:14px 14px 15px;min-width:0}.metric-icon{display:grid;place-items:center;width:28px;height:28px;border-radius:9px;background:#edf2ff;color:var(--blue);font-size:17px;margin-bottom:10px}.metric-card small{display:block;color:var(--muted);font-size:11px;line-height:1.4;min-height:29px}.metric-card strong{display:block;font-size:20px;letter-spacing:-.04em;margin-top:4px;overflow-wrap:anywhere}.metric-card em{font-size:11px;font-style:normal;font-weight:600;color:var(--muted);margin-left:3px}
.stats-card{padding:18px 16px;margin-top:12px}.section-title{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:18px}.section-title h2{font-size:16px;margin:0;font-weight:800}.section-title p{font-size:11px;color:var(--muted);margin:4px 0 0}.section-mark{font-size:10px;font-weight:800;color:#a3adbb;letter-spacing:.1em;padding-top:3px}
.category-list{display:grid;gap:17px}.category-row-top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px}.category-name{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700}.category-row-top>strong{font-size:12px;font-weight:800;font-variant-numeric:tabular-nums}.category-swatch{width:9px;height:9px;border-radius:3px;background:#5279d1}.swatch-1{background:#26a69a}.swatch-2{background:#e5a34d}.swatch-3{background:#9b78d0}.swatch-4{background:#52a5c9}.swatch-5{background:#e07886}
.bar-track{height:7px;background:#f0f3f7;border-radius:99px;overflow:hidden}.bar-fill{display:block;height:100%;background:#5279d1;border-radius:99px;transition:width .25s}.income-category-fill{background:linear-gradient(90deg,#278b73,#78c4aa)}.expense-category-fill{background:linear-gradient(90deg,#d96f91,#efa6b9)}.fill-1{background:#26a69a}.fill-2{background:#e5a34d}.fill-3{background:#9b78d0}.fill-4{background:#52a5c9}.fill-5{background:#e07886}.category-share{display:block;text-align:right;color:#9aa4b1;font-size:10px;margin-top:4px}
.daily-list{display:grid;gap:13px}.daily-row{display:flex;align-items:center;gap:11px}.daily-date{display:flex;align-items:baseline;justify-content:center;gap:1px;width:34px;flex:none}.daily-date strong{font-size:16px}.daily-date span{font-size:10px;color:var(--muted)}.daily-date.week-index{width:48px;gap:0;white-space:nowrap}.daily-date.week-index strong{font-size:12px}.daily-bar-wrap{flex:1;min-width:0}.daily-bar-track{height:7px;background:#f0f3f7;border-radius:99px;overflow:hidden}.daily-bar-track span{display:block;height:100%;background:linear-gradient(90deg,#4f7bd7,#6b9de9);border-radius:99px}.daily-bar-wrap small{display:block;font-size:10px;color:#9aa4b1;margin-top:3px}.daily-amount{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.empty-state{display:flex;align-items:center;flex-direction:column;text-align:center;padding:34px 18px;background:#fff;border:1px dashed #dce3ec;border-radius:18px}.empty-icon{display:grid;place-items:center;width:48px;height:48px;border-radius:16px;background:#edf2ff;color:var(--blue);font-size:23px;margin-bottom:12px}.empty-state strong{font-size:14px}.empty-state p{font-size:12px;color:var(--muted);margin:6px 0 17px}.empty-state button{min-width:140px}.stats-empty{margin-top:8px}
.bottom-nav{position:fixed;z-index:10;left:50%;transform:translateX(-50%);bottom:calc(10px + env(safe-area-inset-bottom));width:min(calc(100% - 28px),460px);display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;padding:6px;background:#ffffffed;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border:1px solid #e8edf2;border-radius:19px;box-shadow:0 8px 30px #20324b18}.bottom-nav button{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-width:0;min-height:56px;border:1px solid transparent;background:transparent;color:var(--muted);padding:6px 2px;border-radius:14px;font-size:10px;line-height:1.2;font-weight:750;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:background .18s ease,color .18s ease,transform .18s ease,border-color .18s ease}.bottom-nav button:active{transform:scale(.96)}.bottom-nav button.active{background:color-mix(in srgb,var(--blue) 16%,white);border-color:color-mix(in srgb,var(--blue) 30%,white);color:var(--blue-dark);box-shadow:0 3px 9px color-mix(in srgb,var(--blue) 12%,transparent)}.nav-icon{display:grid;place-items:center;width:29px;height:29px;border-radius:10px;color:currentColor;transition:background .18s ease,transform .18s ease}.nav-icon svg{display:block;width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.bottom-nav button.active .nav-icon{background:color-mix(in srgb,var(--blue) 12%,white);transform:translateY(-1px)}.bottom-nav button:focus-visible{outline:2px solid var(--blue-dark);outline-offset:2px}

.pending-transfer-panel{padding:10px 13px;margin-bottom:12px}.pending-transfer-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}.pending-transfer-heading h2{font-size:14px;margin:0}.pending-refresh{padding:4px 7px;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:11px;font-weight:700}.pending-refresh:active{background:var(--paper)}.pending-transfer-list{display:grid;gap:5px}.pending-transfer-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid var(--line)}.pending-transfer-main{display:grid;gap:4px;min-width:0}.pending-transfer-main strong{font-size:12px;overflow-wrap:anywhere}.pending-transfer-main span{font-size:11px;color:var(--muted)}.pending-transfer-actions{display:flex;align-items:center;gap:7px;flex:none}.pending-delete{width:29px;height:29px;border:1px solid var(--line);border-radius:50%;background:var(--card);color:var(--muted);font-size:20px;line-height:1;display:grid;place-items:center}.pending-retry{padding:7px 9px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--blue-dark);font-size:11px;font-weight:800;white-space:nowrap}.pending-transfer-status{flex:none;padding:5px 8px;border-radius:99px;font-size:10px;font-weight:800}.transfer-done{background:#e5f6ed;color:#24815b}.transfer-waiting{background:#fff3d7;color:#9b7620}.pending-transfer-empty{padding:12px 0;color:var(--muted);font-size:12px}
.investment-note{padding:12px 14px;margin:-5px 0 14px;border-radius:13px;background:var(--card);border:1px solid var(--line);font-size:12px;line-height:1.7;color:var(--muted)}
.investment-card{padding:16px;margin-bottom:13px}
.investment-card-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:15px}
.investment-card-heading h2{margin:0;font-size:17px}.investment-card-heading p{margin:3px 0 0;color:var(--muted);font-size:12px}
.investment-unit{padding:5px 10px;border-radius:9px;background:var(--paper);font-size:12px;font-weight:800;color:var(--blue)}
.investment-summary{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:13px;padding:12px;background:var(--paper);border-radius:12px}
.investment-summary div{display:grid;gap:4px}.investment-summary small{font-size:11px;color:var(--muted)}.investment-summary strong{font-size:17px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.transfer-amount{color:var(--blue)}
.investment-positive{color:#25845f}.investment-negative{color:#c44f69}.investment-updated{margin:11px 0 13px;color:var(--muted);font-size:11px}
.investment-save{width:100%}.investment-footnote{font-size:11px;line-height:1.7;color:var(--muted);padding:0 4px}
.year-picker{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:-4px 0 13px;padding:10px 13px;background:#fff;border:1px solid #edf0f4;border-radius:13px;font-size:12px;font-weight:700;color:var(--muted)}.year-picker select{width:125px;padding:8px 10px;font-size:13px;font-weight:750;color:var(--ink)}.annual-hero{margin-bottom:0}.year-month-list{display:grid;gap:15px}.year-month-row{display:grid;grid-template-columns:36px minmax(40px,1fr) minmax(78px,auto);align-items:center;gap:10px}.year-month-label{font-size:12px;font-weight:700;color:#647184}.year-month-track{height:8px;border-radius:99px;background:#f0f3f7;overflow:hidden}.year-month-track span{display:block;height:100%;border-radius:99px;background:var(--blue);transition:width .2s}.year-month-row strong{text-align:right;font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}.category-share{display:block;color:#9aa4b1;font-size:10px;margin-top:5px}
.entry-mode-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.3fr);gap:8px;margin:-5px 0 12px}.manual-add-button{display:flex;align-items:center;justify-content:center;gap:5px;min-width:0;min-height:40px;padding:4px 4px;border:1px solid #e8e8ee;border-radius:11px;background:rgba(255,255,255,.88);color:#454b57;font-size:12px;font-weight:700;white-space:nowrap;box-shadow:0 2px 5px rgba(40,45,60,.04);transition:transform .15s,box-shadow .15s}.manual-add-button:active{transform:scale(.97);box-shadow:none}.entry-mode-icon{display:inline-flex;align-items:center;justify-content:center;flex:0 0 22px;width:22px;height:22px;border-radius:7px;font-size:17px;font-weight:800;line-height:1}.expense-icon{background:#fff0ef;color:#d85d59}.income-icon{background:#eaf7ee;color:#329464}.transfer-icon{background:#edf3ff;color:#587fc4;font-size:17px}.income-add-button{background:rgba(255,255,255,.88);color:#454b57;border-color:#e8e8ee}.type-switch{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:5px;border-radius:13px;background:#f2f5f9}.type-switch button{border:0;border-radius:9px;padding:9px;background:transparent;color:#788495;font-size:13px;font-weight:800}.type-switch button.selected{background:#fff;color:#315fbd;box-shadow:0 2px 8px #20324b12}.type-switch button:last-child.selected{color:#16836f}.income-amount-wrap>span{color:#16836f}.income-category-dot{background:#e5f7ef;color:#16836f}.income-amount{color:#16836f}.income-text{color:#16836f!important}.expense-text{color:#d84d4d!important}.batch-actions-empty{margin-top:12px}.transfer-count-link{display:inline-flex;align-items:center;gap:5px;padding:2px 0;border:0;background:transparent;color:inherit;font:inherit;font-weight:800;text-align:left;cursor:pointer}.transfer-count-link span{color:#587fc4;font-size:18px}.transfer-count-link:active{opacity:.65}.income-expense-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:11px 0}.income-expense-strip>div{display:flex;flex-direction:column;gap:4px;min-width:0;padding:12px 10px;background:#fff;border:1px solid #edf0f4;border-radius:13px}.income-expense-strip small{font-size:10px;color:var(--muted)}.income-expense-strip strong{font-size:clamp(12px,3.2vw,15px);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.piggy-card{display:flex;align-items:center;gap:13px;margin:12px 0;padding:15px;background:linear-gradient(135deg,#fff9ef,#fff);border:1px solid #f5e9d6;border-radius:18px;transition:background .2s,border-color .2s}.piggy-character{display:grid;place-items:center;flex:none;width:64px;height:64px;border-radius:20px;background:#fff0dc;font-size:35px;letter-spacing:-8px;padding-right:7px}.piggy-content{flex:1;min-width:0}.piggy-title{font-size:13px;font-weight:850}.piggy-status{font-size:11px;color:#8c7a64;margin:3px 0 9px}.piggy-track{height:10px;border-radius:99px;background:#f1e7dc;overflow:hidden}.piggy-track span{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#74c6a7,#f0bf5e);transition:width .35s,background .2s}.piggy-numbers{display:flex;justify-content:space-between;gap:8px;margin-top:5px;font-size:10px;color:#8c7a64}.piggy-numbers strong{font-size:11px;color:#5b5044}.piggy-sweating{background:linear-gradient(135deg,#fff0ed,#fff);border-color:#ffc6bc}.piggy-sweating .piggy-character{background:#ffe1dc;animation:piggy-shake .5s ease-in-out infinite alternate}.piggy-sweating .piggy-track span{background:linear-gradient(90deg,#ffad64,#ee5b55)}.piggy-sweating .piggy-status{color:#cb5148}.piggy-broken{background:linear-gradient(135deg,#fff0f0,#fff);border-color:#f3a4a4}.piggy-broken .piggy-character{background:#ffe0e0;filter:grayscale(.2);animation:piggy-shake .18s linear 3}.piggy-broken .piggy-track span{background:#dc4242}.piggy-broken .piggy-status{color:#c92f3b;font-weight:800}.piggy-empty{background:#f8fafc;border-color:#e8edf2}.piggy-empty .piggy-character{background:#edf2ff}.piggy-empty .piggy-track span{background:#b7c2d2}@keyframes piggy-shake{from{transform:rotate(-4deg)}to{transform:rotate(4deg)}}.category-emoji{display:grid;place-items:center;width:25px;height:25px;border-radius:8px;background:#f2f5fb;font-size:15px}.annual-income-strip{margin-top:10px}

/* しろちゃんとちび毛のテーマ：クリーム色、桜色、暖かな黄色 */
.puppy-pair{gap:0;letter-spacing:0;padding:3px}
.puppy-pair img{display:block;width:43px;height:43px;object-fit:contain;flex:none;filter:drop-shadow(0 2px 1px #7a4c3010);transition:transform .2s,filter .2s}
.puppy-pair img+img{margin-left:-5px}
.puppy-pair .puppy-expression{width:100%;height:100%;object-fit:contain;border-radius:12px}
.puppy-sweating img{transform:rotate(4deg) translateY(-2px)}
.puppy-broken img:first-child{transform:rotate(-8deg) translateY(2px);filter:grayscale(.35)}
.puppy-broken img:last-of-type{transform:rotate(8deg) translateY(-1px);filter:grayscale(.2)}
.puppy-empty img{opacity:.78}

.brand-mark{box-shadow:inset 0 0 0 1px #f8dce4,0 4px 12px #d96f9110}
.button-primary{background:linear-gradient(135deg,#e989a7,#d96f91);box-shadow:0 4px 10px #d96f9126}
.button-primary:active{background:#bd5376}
.button-secondary{background:#fff0f4;color:#b95478;border-color:#f8dce5}
.button-secondary:active{background:#ffe5ed}
.bottom-nav button.active{background:color-mix(in srgb,var(--blue) 15%,white);color:var(--blue-dark);border-color:color-mix(in srgb,var(--blue) 30%,white)}
.bottom-nav{border-color:#f3e2e7;box-shadow:0 8px 30px #a75d7414}
.page-heading .heading-icon,.metric-icon,.empty-icon{background:#fff0f4;color:#bd5376}
.hero-total{background:linear-gradient(130deg,#e989a7 0%,#d96f91 100%);box-shadow:0 10px 24px #d96f9126}
.entry-number{background:#fff0f4;color:#bd5376}
.count-pill{background:#eaf7ef;color:#44866d}
.capture-panel,.entry-card,.stats-card,.metric-card,.ledger{border-color:#f3e7e9}
.piggy-card{background:linear-gradient(135deg,#fff8e9,#fff);border-color:#f6e6d3}
.piggy-sweating{background:linear-gradient(135deg,#fff0f4,#fff);border-color:#f5c5d4}
.piggy-broken{background:linear-gradient(135deg,#fff0f0,#fff);border-color:#f1b6c2}
.puppy-pair{display:flex;align-items:center;justify-content:center;gap:0;position:relative;flex:none;width:90px;height:76px;border-radius:23px;background:linear-gradient(135deg,#fff0e4,#ffeef4);font-size:28px;letter-spacing:-7px;padding-right:7px;transition:transform .2s,background .2s}
.puppy-pair span{display:inline-block;filter:drop-shadow(0 2px 1px #7a4c3010)}
.puppy-pair small{position:absolute;left:0;right:0;bottom:3px;text-align:center;font-size:8px;letter-spacing:.02em;color:#a77a85;font-weight:800}
.puppy-sweating{background:linear-gradient(135deg,#fff0dc,#ffe8ef);animation:puppy-bob .6s ease-in-out infinite alternate}
.puppy-broken{background:linear-gradient(135deg,#ffe6eb,#fff0f0);animation:puppy-shake .2s linear 3}
.puppy-empty{background:linear-gradient(135deg,#f2f5ff,#fff0f4)}
.puppy-happy{background:linear-gradient(135deg,#fff0e4,#fff0f6)}
@keyframes puppy-bob{from{transform:translateY(0) rotate(-2deg)}to{transform:translateY(-2px) rotate(2deg)}}
@keyframes puppy-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-2px)}75%{transform:translateX(2px)}}
@media(prefers-reduced-motion:reduce){.puppy-sweating,.puppy-broken{animation:none}}

@media(min-width:480px){main{padding-left:22px;padding-right:22px}.stats-card{padding:20px}.hero-total{padding:25px 24px 20px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
.edit-overlay{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:18px;background:#2f253566;backdrop-filter:blur(3px)}
.edit-dialog{display:grid;gap:14px;width:min(100%,460px);max-height:min(88dvh,760px);overflow:auto;padding:20px;background:#fffaf9;border:1px solid #f3e0e6;border-radius:22px;box-shadow:0 20px 70px #38233530}
.edit-dialog-heading{display:flex;align-items:center;justify-content:space-between}
.edit-dialog-heading h2{font-size:19px;margin:0}
.edit-dialog-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.edit-dialog .type-switch{margin:0}

.trend-card{overflow:hidden}.trend-summary{display:flex;align-items:baseline;gap:8px;margin:2px 0 4px}.trend-summary strong{font-size:22px;font-weight:800;color:var(--ink)}.trend-summary span,.trend-note{font-size:11px;color:var(--muted)}.trend-chart{display:block;width:100%;height:auto;overflow:visible;margin-top:8px}.chart-grid-line{stroke:var(--line);stroke-width:1}.chart-line{fill:none;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}.income-chart-line{stroke:#278b73}.expense-chart-line{stroke:#d96f91}.expense-chart-area{fill:#d96f9120;stroke:none}.ratio-chart-line{stroke:#d96f91}.chart-point{stroke:#fff;stroke-width:1.2}.income-chart-point{fill:#278b73}.expense-chart-point{fill:#d96f91}.ratio-chart-point{fill:#d96f91}.chart-reference-line{stroke:#d5a34b;stroke-width:1.2;stroke-dasharray:4 4}.chart-reference-danger{stroke:#d96f91}.trend-month-labels{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));padding:0 2px;text-align:center;color:var(--muted);font-size:10px}
.trend-month-labels button{min-width:0;min-height:32px;padding:7px 0;border:0;border-radius:7px;background:transparent;color:inherit;font-size:11px;cursor:pointer;touch-action:manipulation}.trend-month-labels button:hover,.trend-month-labels button:focus-visible{background:color-mix(in srgb,var(--blue) 12%,transparent);color:var(--ink);outline:2px solid transparent}
.trend-month-labels button.trend-month-selected{background:#fff0f4;color:#bd5376;font-weight:850}
.clickable-chart-point{cursor:pointer;outline:none}
.clickable-chart-point:focus,.clickable-chart-point.chart-point-selected{stroke:#bd5376;stroke-width:2.5}
.income-month-breakdown{margin-top:14px;padding:13px;background:#fff9fa;border:1px solid #f3e2e7;border-radius:14px}
.ratio-detail-amounts{display:grid;grid-template-columns:1fr 1fr;gap:9px}.ratio-detail-amounts>div{display:grid;gap:5px;padding:11px;background:#fff;border:1px solid #f3e7e9;border-radius:11px}.ratio-detail-amounts span{font-size:11px;color:var(--muted)}.ratio-detail-amounts strong{font-size:14px;font-variant-numeric:tabular-nums}
.income-breakdown-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
.income-breakdown-heading h3{margin:0;font-size:14px}
.income-breakdown-heading p{margin:3px 0 0;font-size:10px;color:var(--muted)}
.income-breakdown-heading>strong{font-size:16px;white-space:nowrap;color:#16836f}.trend-note{margin:8px 0 0;line-height:1.5}

.header-logout{flex-shrink:0;white-space:nowrap;border:1px solid var(--line);border-radius:999px;padding:7px 10px;background:var(--card);color:var(--muted);font-size:11px;font-weight:700;cursor:pointer}
.theme-switcher{display:flex;align-items:center;gap:6px;margin:-13px 0 17px;padding:0 0 2px;flex-wrap:wrap}
.theme-switcher>span{font-size:11px;color:var(--muted);font-weight:700;margin-right:2px}
.theme-switcher button{display:flex;align-items:center;gap:5px;padding:5px 8px;border:1px solid var(--line);border-radius:99px;background:var(--card);color:var(--muted);font-size:10px;font-weight:700}
.theme-switcher button i{display:block;width:10px;height:10px;border-radius:50%;box-shadow:inset 0 0 0 1px #00000010}
.theme-switcher button.selected{border-color:var(--blue);color:var(--blue-dark);background:var(--card);box-shadow:0 0 0 1px var(--blue) inset}
main.theme-blue{--ink:#34485b;--muted:#74899b;--line:#dceaf5;--blue:#78a9d6;--blue-dark:#4f87ba;--paper:#f2f8fd;--card:#fff}
main.theme-yellow{--ink:#5b5037;--muted:#93845f;--line:#f0e5bc;--blue:#d9b957;--blue-dark:#ad8c2e;--paper:#fffbed;--card:#fff}
main.theme-green{--ink:#3d5949;--muted:#789181;--line:#dcebe0;--blue:#78ad91;--blue-dark:#4e896b;--paper:#f1f9f3;--card:#fff}
main.theme-blue .button-secondary,main.theme-blue .bottom-nav button.active,main.theme-blue .page-heading .heading-icon,main.theme-blue .metric-icon,main.theme-blue .empty-icon,main.theme-blue .entry-number,main.theme-blue .calendar-reset,main.theme-blue .trend-month-labels button.trend-month-selected{background:#e5f2fc;color:#4f87ba;border-color:#d1e6f7}
main.theme-yellow .button-secondary,main.theme-yellow .bottom-nav button.active,main.theme-yellow .page-heading .heading-icon,main.theme-yellow .metric-icon,main.theme-yellow .empty-icon,main.theme-yellow .entry-number,main.theme-yellow .calendar-reset,main.theme-yellow .trend-month-labels button.trend-month-selected{background:#fff5cf;color:#a9892d;border-color:#f0e5bc}
main.theme-green .button-secondary,main.theme-green .bottom-nav button.active,main.theme-green .page-heading .heading-icon,main.theme-green .metric-icon,main.theme-green .empty-icon,main.theme-green .entry-number,main.theme-green .calendar-reset,main.theme-green .trend-month-labels button.trend-month-selected{background:#e4f3e8;color:#4e896b;border-color:#d1e8d8}
main.theme-blue .button-primary{background:#78a9d6}main.theme-blue .hero-total{background:linear-gradient(130deg,#78a9d6,#4f87ba)}
main.theme-yellow .button-primary{background:#d9b957}main.theme-yellow .hero-total{background:linear-gradient(130deg,#d9b957,#ad8c2e)}
main.theme-green .button-primary{background:#78ad91}main.theme-green .hero-total{background:linear-gradient(130deg,#78ad91,#4e896b)}
main.theme-blue .calendar-day.calendar-has-spend{background:#e5f2fc;border-color:#d1e6f7}main.theme-blue .calendar-day.calendar-selected{background:#78a9d6;border-color:#78a9d6}
main.theme-yellow .calendar-day.calendar-has-spend{background:#fff5cf;border-color:#f0e5bc}main.theme-yellow .calendar-day.calendar-selected{background:#d9b957;border-color:#d9b957}
main.theme-green .calendar-day.calendar-has-spend{background:#e4f3e8;border-color:#d1e8d8}main.theme-green .calendar-day.calendar-selected{background:#78ad91;border-color:#78ad91}
main.theme-blue .brand-mark{background:linear-gradient(135deg,#eaf5fd,#dcecf9);box-shadow:inset 0 0 0 1px #d1e6f7}
main.theme-yellow .brand-mark{background:linear-gradient(135deg,#fff9df,#f9edc1);box-shadow:inset 0 0 0 1px #f0e5bc}
main.theme-green .brand-mark{background:linear-gradient(135deg,#edf8ef,#dcefe0);box-shadow:inset 0 0 0 1px #d1e8d8}


.category-row-clickable{cursor:pointer;border-radius:12px;padding:8px;margin:-8px;transition:background .15s,transform .15s}
.category-row-clickable:hover,.category-row-clickable:focus-visible{background:color-mix(in srgb,var(--blue) 8%,transparent);outline:none}
.category-row-clickable:active{transform:scale(.99)}








.annual-month-list,.day-group-list{display:grid;gap:10px;width:100%;box-sizing:border-box;margin:0;padding:0;background:transparent;border:0;box-shadow:none;overflow:visible}.entry-day-group{overflow:hidden;background:var(--card);border:1px solid var(--line);border-radius:14px}.entry-day-heading{display:grid;grid-template-columns:18px auto auto 1fr;align-items:center;gap:8px;width:100%;padding:13px 12px;border:0;background:var(--card);color:var(--ink);text-align:left}.entry-day-chevron{color:var(--blue-dark);font-size:16px}.entry-day-heading strong{font-size:13px}.entry-day-count{font-size:11px;color:var(--muted)}.entry-day-total{text-align:right;font-size:12px;font-weight:800;font-variant-numeric:tabular-nums}.entry-day-items{margin:0;border:0;border-radius:0;box-shadow:none}.entry-day-items li:first-child{border-top:1px solid var(--line)}.entry-day-items li{padding-left:10px;padding-right:10px}.detail-filter-strip{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0 14px;color:var(--muted);font-size:12px}.detail-filter-strip button{min-height:34px;padding:7px 10px;font-size:12px;white-space:nowrap} .load-more-wrap{display:flex;justify-content:center;padding:14px 0 28px}.load-more-button{width:100%;max-width:320px;padding:12px 16px;font-size:13px;font-weight:700}

.pie-chart-layout{display:flex;flex-direction:column;align-items:stretch;gap:16px}.category-pie{width:min(100%,188px);align-self:center;aspect-ratio:1;border-radius:50%;margin:0;border:5px solid var(--card);box-shadow:0 4px 18px #20324b16}.pie-legend{display:grid;gap:7px;min-width:0;width:100%}.pie-legend-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;padding:10px 11px;border-radius:9px;background:color-mix(in srgb,var(--line) 24%,transparent)}.pie-legend-name{display:flex;align-items:center;gap:9px;min-width:0;font-size:12px;font-weight:700}.pie-legend-name>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pie-legend-dot{display:block;flex:none;width:10px;height:10px;border-radius:3px;box-shadow:0 0 0 2px #fff}.pie-legend-values{display:flex;flex:none;align-items:center;flex-direction:row;gap:10px;min-width:0}.pie-legend-values strong{font-size:12px;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums}.pie-legend-values small{display:inline-block;min-width:42px;text-align:right;font-size:11px;font-weight:800;color:var(--blue-dark)}.annual-income-bars .category-row{padding:8px 0}.clickable-chart-point{cursor:pointer;outline:none}.clickable-chart-point:focus-visible{stroke:var(--ink);stroke-width:3}.stats-period-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin:0 0 14px;border-radius:13px;background:color-mix(in srgb,var(--blue) 15%,var(--card))}.stats-period-tabs button{min-height:38px;border:0;border-radius:10px;background:transparent;color:var(--muted);font-size:13px;font-weight:750}.stats-period-tabs button.selected{background:var(--card);color:var(--blue-dark);box-shadow:0 2px 8px color-mix(in srgb,var(--blue) 18%,transparent);outline:1px solid color-mix(in srgb,var(--blue) 30%,transparent)}.entry-type-filter{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;margin:0 0 12px;padding:4px;border-radius:13px;background:color-mix(in srgb,var(--blue) 13%,var(--card))}.entry-type-filter button{min-width:0;min-height:38px;padding:7px 3px;border:0;border-radius:10px;background:transparent;color:var(--muted);font-size:12px;font-weight:750;white-space:nowrap}.entry-type-filter button.selected{background:#fff;color:var(--blue-dark);box-shadow:0 2px 8px #4b23300d}.calendar-actions{display:flex;align-items:center;gap:5px}@media(max-width:390px){.pie-legend-row{gap:6px;padding:9px 8px}.pie-legend-values{gap:6px}.pie-legend-values strong{font-size:11px}.pie-legend-name{font-size:11px}.bottom-nav{width:calc(100% - 18px);gap:3px}.bottom-nav button{font-size:10px;padding:6px 1px}}

.pie-chart-layout{display:grid;grid-template-columns:minmax(110px,44%) minmax(0,1fr);align-items:center;gap:10px}
.category-pie.donut-chart{width:100%;max-width:210px;aspect-ratio:1;position:relative;display:grid;place-items:center;margin:auto;border:0}
.donut-center{width:69%;height:69%;background:var(--card);border-radius:50%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:7px;text-align:center;box-shadow:0 1px 7px #0000000b;min-width:0}
.donut-center span{font-size:10px;color:var(--muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.donut-center strong{font-size:clamp(12px,3vw,18px);letter-spacing:-.04em;overflow-wrap:anywhere}
.donut-center small{font-size:13px;font-weight:800}
.pie-legend{max-height:260px;overflow-y:auto;gap:5px;align-content:start}
.pie-legend-row{justify-content:flex-start;padding:8px;min-height:32px;border:1px solid transparent;cursor:pointer}
.pie-legend-row.donut-category-active{border-color:var(--blue);background:color-mix(in srgb,var(--blue) 10%,var(--card))}
.pie-legend-name{font-size:11px;min-width:0}
@media(max-width:390px){.pie-chart-layout{grid-template-columns:minmax(100px,43%) minmax(0,1fr);gap:8px}.donut-center strong{font-size:12px}.pie-legend-row{padding:7px 5px}}
.donut-detail-link{font-size:11px;font-weight:700;border:1px solid var(--line);border-radius:9px;background:var(--card);padding:8px 5px;color:var(--blue-dark);width:100%}.donut-detail-link:disabled{opacity:.45}
.pie-chart-layout.donut-vertical{display:flex;flex-direction:column;align-items:center;gap:16px}
.donut-vertical .category-pie.donut-chart{width:min(100%,230px);max-width:230px;cursor:pointer;touch-action:manipulation}
.donut-vertical .donut-center{pointer-events:none}
.donut-vertical .pie-legend{display:flex;flex-wrap:nowrap;gap:7px;width:100%;max-height:none;overflow-x:auto;overflow-y:hidden;padding:4px 2px 8px;scrollbar-width:thin;justify-content:flex-start}
.donut-vertical .pie-legend-row{flex:0 0 auto;width:auto;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px;font-size:11px;border-radius:999px;padding:8px 11px;min-height:36px}
.donut-vertical .pie-legend-dot{width:9px;height:9px;border-radius:50%}
@media(min-width:520px){.donut-vertical .pie-legend{justify-content:center;flex-wrap:wrap;overflow:visible}}

/* Unified visual system: theme tokens, interaction, components and charts. */
main{
 --radius-sm:10px;--radius-md:15px;--radius-lg:20px;
 --shadow-soft:0 5px 24px rgba(51,46,59,.055);
 --focus-ring:color-mix(in srgb,var(--blue) 28%,transparent);
 --tint:color-mix(in srgb,var(--blue) 10%,var(--card));
 --chart-1:#d96f91;--chart-2:#e2a16b;--chart-3:#9476bb;--chart-4:#6eae9a;--chart-5:#d6b252;
 --chart-6:#b879a6;--chart-7:#7d9cbd;--chart-8:#d98578;--chart-9:#91a96d;--chart-10:#bc8b72;
}
main.theme-blue{--chart-1:#689ed2;--chart-2:#8b8fce;--chart-3:#67ada8;--chart-4:#d1ac70;--chart-5:#a58ac8;--chart-6:#73b6cc;--chart-7:#b17caa;--chart-8:#8ba77c;--chart-9:#df988f;--chart-10:#849cad}
main.theme-yellow{--chart-1:#c9a441;--chart-2:#d98573;--chart-3:#90a86a;--chart-4:#a78cc2;--chart-5:#e0b778;--chart-6:#83b0a8;--chart-7:#ba9385;--chart-8:#d69ea8;--chart-9:#9d9fae;--chart-10:#b0a074}
main.theme-green{--chart-1:#69a68b;--chart-2:#a2b96f;--chart-3:#80a0cb;--chart-4:#d4aa6e;--chart-5:#ad8fc4;--chart-6:#7fb8ad;--chart-7:#d18e91;--chart-8:#91a878;--chart-9:#ac99b0;--chart-10:#b8a077}
main .stats-card,main .panel,main .metric-card,main .investment-card{
 border-color:var(--line);border-radius:var(--radius-lg);box-shadow:var(--shadow-soft);
}
main .stats-card{padding:20px 17px}
main .page-heading h1{letter-spacing:-.045em;line-height:1.25}
main .heading-icon,main .metric-icon,main .empty-icon{color:var(--blue-dark);background:var(--tint)}
main button{transition:background-color .18s,border-color .18s,color .18s,box-shadow .18s,transform .15s}
main button:not(:disabled):active{transform:scale(.975)}
main button:focus-visible,main [role="button"]:focus-visible,main a:focus-visible{
 outline:3px solid var(--focus-ring);outline-offset:3px
}
main input:focus,main select:focus,main textarea:focus{border-color:var(--blue);box-shadow:0 0 0 3px var(--focus-ring)}
main input,main textarea,main select{border-color:var(--line);background:var(--card);border-radius:var(--radius-sm)}
main .button-primary{border-color:transparent;background:var(--blue-dark);box-shadow:0 4px 12px var(--focus-ring);font-weight:750}
main .button-secondary,main .calendar-reset,main .period-reset{background:var(--tint);color:var(--blue-dark);border-color:var(--line)}
main .type-switch button.selected,main .entry-type-filter button.selected,main .stats-period-tabs button.selected{color:var(--blue-dark);border-color:var(--blue);background:var(--tint)}
main .bottom-nav{background:color-mix(in srgb,var(--card) 94%,transparent);border-color:var(--line);box-shadow:0 9px 28px rgba(40,42,55,.12)}
main .bottom-nav button{border-radius:13px}
main .bottom-nav button.active{background:var(--tint);color:var(--blue-dark)}
main .bottom-nav .nav-icon{color:inherit}
main .bottom-nav svg{stroke:currentColor}
main .donut-center{background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}
main .donut-vertical .pie-legend-row{border-color:var(--line);background:var(--card);color:var(--ink)}
main .donut-vertical .pie-legend-row.donut-category-active{background:var(--tint);border-color:var(--blue);color:var(--blue-dark)}
main .category-swatch,main .pie-legend-dot{border:1px solid rgba(0,0,0,.06)}
main .entry-day-heading{border-radius:var(--radius-md)}
.draft-controls,.edit-fields{border:0;margin:0;padding:0;min-width:0}.draft-controls:disabled,.edit-fields:disabled{opacity:.7}button:disabled{cursor:not-allowed;opacity:.55}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.category-dialog{max-height:min(85dvh,720px);overflow-y:auto}.icon-picker{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:8px 0 18px}.icon-picker button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-height:64px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);font-size:11px}.icon-picker button.selected{border:2px solid var(--blue);background:var(--tint);color:var(--blue-dark)}.icon-picker svg{width:24px;height:24px}
main .day-group-list .entry-day-group{scroll-margin-top:72px}
main .annual-month-list .entry-day-group{border-radius:var(--radius-md);overflow:hidden}
@media(prefers-reduced-motion:reduce){main *,main *::before,main *::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}

main .heading-icon svg{width:21px;height:21px;display:block}
.ui-line-icon{display:block;width:19px;height:19px;flex:none}.type-action-icon{display:inline-flex;vertical-align:middle;align-items:center;justify-content:center;margin-right:5px}.metric-icon .ui-line-icon{width:18px;height:18px}.type-switch button{display:inline-flex;align-items:center;justify-content:center;gap:3px}.category-line-icon{width:17px;height:17px;margin:auto}.category-dot,.category-emoji{display:inline-grid;place-items:center}
/* Mobile-first PWA shell, usable with all cream themes. */
main{--touch-height:44px;--card-padding:16px;--section-gap:14px;--radius-sm:10px;--radius-md:14px;--radius-lg:18px;
width:100%;max-width:560px;padding:calc(env(safe-area-inset-top) + 10px) 14px calc(env(safe-area-inset-bottom) + 100px);
overscroll-behavior-y:contain}
main .topbar{gap:8px;padding:5px 0 15px;min-height:58px}
main .brand-mark{width:44px;height:44px}
main .brand strong{font-size:16px}
main .page-heading{margin-bottom:14px}
main .page-heading h1{font-size:24px}
main .stats-card,main .panel,main .metric-card{border-radius:var(--radius-lg);box-shadow:0 3px 16px rgba(28,33,44,.045)}
main .stats-card{padding:var(--card-padding)}
main input:not([type=checkbox]):not([type=radio]),main select,main textarea{min-height:var(--touch-height);font-size:16px}
main .button-primary,main .button-secondary,main .entry-type-filter button,main .stats-period-tabs button{min-height:var(--touch-height)}
main .bottom-nav{bottom:calc(8px + env(safe-area-inset-bottom));width:min(calc(100% - 20px),460px);padding:7px;gap:4px;border-radius:22px}
main .bottom-nav button{min-height:52px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:11px;font-weight:750}
main .bottom-nav .nav-icon{display:grid;place-items:center;min-height:23px}
main .bottom-nav .nav-icon svg{width:21px;height:21px}
main .piggy-card{border-radius:var(--radius-lg);gap:12px;min-height:104px}
main .puppy-pair{width:86px;min-width:86px;min-height:80px;position:relative}
main .puppy-pair img{width:43px;height:43px}
main .piggy-content{min-width:0}
main .piggy-sweating{border-color:#eac56d;background:linear-gradient(135deg,#fff8e9,var(--card))}
main .piggy-broken{border-color:#eaa3ad;background:linear-gradient(135deg,#fff0f1,var(--card))}
main .puppy-pair.puppy-sweating::after,main .puppy-pair.puppy-broken::after{position:absolute;top:0;right:0;display:grid;place-items:center;width:25px;height:25px;border-radius:50%;font-size:15px;box-shadow:0 2px 8px #00000014}
main .puppy-pair.puppy-sweating::after{content:"💦";background:#fff7df}
main .puppy-pair.puppy-broken::after{content:"💥";background:#ffebed}
main .piggy-sweating .piggy-status{color:#987018}
main .piggy-broken .piggy-status{color:#b74358}
@media(max-width:370px){main{padding-left:12px;padding-right:12px}main .bottom-nav{width:calc(100% - 12px);padding:5px;gap:2px}main .bottom-nav button{font-size:10px}main .topbar{gap:5px}main .brand small{font-size:10px}}
@media(min-width:561px){main{border-inline:1px solid var(--line)}}

/* Input shortcuts reuse the exact SVG paths from the draft/edit type selector. */
main .entry-mode-row .manual-add-button{min-height:44px;gap:7px}
main .entry-mode-row .entry-mode-icon{background:transparent;color:var(--blue-dark);border-radius:0;flex:0 0 19px;width:19px;height:19px}
main .entry-mode-row .entry-mode-icon .ui-line-icon{width:19px;height:19px}

.investment-principal{display:grid;gap:3px;padding:12px 14px;margin:0 0 14px;border-radius:14px;background:var(--tint);color:var(--ink)}
.investment-principal strong{font-size:21px;font-variant-numeric:tabular-nums}
.investment-principal small{font-size:11px;color:var(--muted)}

/* Receipt/statement OCR mode tabs: equal-width and theme-aware. */
main .capture-panel .receipt-mode-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;width:100%;padding:5px;margin-bottom:12px;border:1px solid var(--line);border-radius:15px;background:var(--tint)}
main .capture-panel .receipt-mode-tabs button{appearance:none;display:flex;align-items:center;justify-content:center;min-width:0;width:100%;min-height:44px;padding:10px 12px;border:1px solid transparent;border-radius:11px;background:transparent;color:var(--muted);font-size:14px;font-weight:750;line-height:1.3;cursor:pointer;transition:background .16s,color .16s,box-shadow .16s}
main .capture-panel .receipt-mode-tabs button.selected{background:var(--card);border-color:var(--blue);color:var(--blue-dark);box-shadow:0 2px 9px color-mix(in srgb,var(--blue) 14%,transparent)}
main .capture-panel .receipt-mode-tabs button:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
main .capture-panel .action-row .upload-button,main .capture-panel .action-row>button{min-height:44px}
@media(max-width:360px){main .capture-panel .receipt-mode-tabs button{font-size:13px;padding:9px 6px}}
/* Five equal bottom tabs: maintain a single row on narrow iPhones. */
main .bottom-nav{grid-template-columns:repeat(5,minmax(0,1fr));max-width:460px}
main .bottom-nav button{min-width:0;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-inline:2px}
main .bottom-nav button .nav-icon{width:100%;flex-shrink:0}
main .bottom-nav button span:last-child{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis}
@media(max-width:390px){main .bottom-nav{gap:2px;padding:5px}main .bottom-nav button{font-size:10px;padding-inline:0}}
/* Payment-method selector styling is scoped to PaymentMethodSwitcher.vue. */
.text-entry-details{margin-top:10px}.text-entry-details summary{cursor:pointer;color:var(--muted);font-size:13px;padding:8px 0}.text-entry-details[open] summary{margin-bottom:8px}.text-entry-details textarea{width:100%;box-sizing:border-box}
/* Period controls live alongside the section title, not in the global top bar. */
.page-heading{gap:10px;min-width:0}.page-heading>div:first-child{min-width:0}.heading-period{display:flex;align-items:center;gap:5px;flex:none;min-width:0}.heading-period .month{width:135px;max-width:100%;font-size:13px}.heading-year{display:flex;align-items:center;gap:3px;flex:none;padding:0 8px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--muted);font-size:12px;font-weight:750}
@media(max-width:390px){.page-heading .heading-period .month{width:115px;font-size:12px}.page-heading .heading-period .period-reset{padding:8px 6px}.page-heading:has(.heading-period),.page-heading:has(.heading-year){gap:6px}}
</style>

<style>
/* Right-side swipe actions: both buttons open with one left swipe. */
.ledger li{background:#fff}
.ledger li .ledger-row-content{transform:translateX(0);box-sizing:border-box;width:100%}
.ledger li:not(.swiped-open) .ledger-row-content{transform:translateX(-5px)}
.ledger li.receipt-available:not(.swiped-open) .ledger-row-content{transform:translateX(-10px)}
.ledger li.swiped-open .ledger-row-content{transform:translateX(-68px)}
.ledger li.swiped-open.receipt-available .ledger-row-content{transform:translateX(-144px)}
.ledger li .swipe-delete{right:0;width:64px;visibility:hidden}
.ledger li.swiped-open .swipe-delete{visibility:visible}
.ledger li .swipe-receipt{position:absolute;top:0;right:68px;bottom:0;width:72px;border:0;border-radius:10px;background:#397e9b;color:#fff;font-size:12px;font-weight:800;cursor:pointer;visibility:hidden}
.ledger li.swiped-open.receipt-available .swipe-receipt{visibility:visible}
.ledger li:not(.swiped-open)::after{content:'';position:absolute;right:0;top:0;bottom:0;width:5px;background:#e86e86;pointer-events:none}
.ledger li.receipt-available:not(.swiped-open)::after{width:10px;background:linear-gradient(to right,#397e9b 0 5px,#e86e86 5px 10px)}
</style>

<style>.receipt-save-error{color:#9b2938;background:#fff0f1;border:1px solid #e9aab2;border-radius:10px;padding:10px 12px;font-size:13px;font-weight:700}</style>

<style>.receipt-error-banner{position:fixed;z-index:9999;top:calc(env(safe-area-inset-top,0px) + 8px);left:12px;right:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 15px;border:1px solid #df9aa6;border-radius:12px;background:#fff1f3;color:#8d2336;box-shadow:0 5px 22px #42202522;font-weight:700;font-size:13px}.receipt-error-banner button{border:0;background:transparent;color:inherit;font-size:24px;cursor:pointer}</style>

<style>.receipt-attachment-field{display:flex;flex-wrap:wrap;align-items:center;gap:9px;padding:10px 0}.receipt-attachment-label{width:100%;font-size:13px;font-weight:700}.receipt-attachment-button{display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:9px 13px;border-radius:10px}.receipt-attachment-status{font-size:12px;color:var(--muted)}</style>

<style>.receipt-attachment-clear{border:0;background:transparent;color:#397e9b;font-size:12px;font-weight:700;text-decoration:underline;cursor:pointer;padding:5px}.receipt-attachment-status{overflow-wrap:anywhere}</style>

<style>.entry-card>.receipt-attachment-field{display:flex!important;visibility:visible!important;opacity:1!important;position:relative;min-height:70px;flex-direction:row;flex-wrap:wrap;align-items:center;gap:10px;margin:12px 0;padding:12px;border:1px solid #dbe4ef;border-radius:12px;background:#f7f9fc}.entry-card>.receipt-attachment-field .receipt-attachment-label{display:block;width:100%;font-weight:700;color:#475569}.receipt-attachment-disabled{opacity:.5;pointer-events:none}</style>

<style>.input-mode-switch{display:grid;grid-template-columns:1fr 1fr;gap:5px;padding:5px;margin:10px 0 14px;background:var(--line);border-radius:15px}.input-mode-switch button{border:0;border-radius:11px;background:transparent;padding:12px 7px;color:var(--muted);font-size:14px;font-weight:800;cursor:pointer}.input-mode-switch button.selected{background:var(--card);color:var(--blue-dark);box-shadow:0 2px 9px #00000012,inset 0 0 0 1px var(--blue)}.capture-panel{margin-bottom:15px}@media(max-width:480px){.input-mode-switch button{min-height:44px}}</style>

<style>.text-paste-panel{margin:10px 0 14px;padding:12px 14px}.text-paste-panel .text-entry-details{margin:0}
/* Keep both primary entry actions in a stable, narrow-screen row. */
.batch-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;min-width:0;width:100%}
.batch-actions>*{min-width:0;max-width:100%;width:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;white-space:normal;overflow-wrap:anywhere;min-height:44px}
.batch-actions .upload-disabled{opacity:.55;pointer-events:none;cursor:not-allowed}
/* Remove the logo's outer frame across all cream themes. */
main .brand-mark,
main.theme-pink .brand-mark,
main.theme-blue .brand-mark,
main.theme-yellow .brand-mark,
main.theme-green .brand-mark{
  background:transparent;
  box-shadow:none;
  border:none;
  border-radius:0;
  padding:0;
}

/* Low-emphasis draft action, with a full-size 44px touch target. */
.draft-utility-row{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0;margin:4px 1px 0}
.draft-recovery-hint{flex:1;min-width:0;font-size:11px;line-height:1.4;color:var(--muted)}
.draft-discard-inline{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:44px;border:0;background:transparent;box-shadow:none;color:var(--muted);padding:7px 8px;border-radius:9px;font-size:12px;font-weight:500;cursor:pointer}
.draft-discard-inline svg{width:15px;height:15px;flex:none}
.draft-discard-inline:disabled{opacity:.45;cursor:not-allowed}
.draft-discard-inline:focus-visible{outline:2px solid var(--blue);outline-offset:2px}

/* Default balance illustration: local GIF, only for the under-80% / unrecorded state.
   The existing 80% and 100% character images remain unchanged. */
main .puppy-pair.puppy-happy,
main .puppy-pair.puppy-empty{padding:0;background:transparent}
main .puppy-pair img.puppy-default-gif{display:block;width:100%;height:100%;object-fit:contain;flex:none;border:0;border-radius:0;filter:none}
</style>
