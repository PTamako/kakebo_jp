// Advisory duplicate review only: never edit, delete or merge ledger records.
// Backup/restore intentionally continues using the stricter transactionKey.
export const duplicateMerchantName = value =>
  String(value ?? '').normalize('NFKC').toLocaleLowerCase('ja-JP').replace(/[\s\u3000]+/g, '')

// Review matching is intentionally more forgiving than confirmation and backup
// fingerprints. Only known, explicit retailer aliases allow a missing branch.
// Do not strip arbitrary suffixes or match unrelated merchants by amount alone.
const merchantReviewKey = value => duplicateMerchantName(value)
  .replace(/[\u30a1-\u30f6]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60))
  .replace(/[・･、,，.．。/／()（）［］\[\]_-]/g, '')

const merchantBrands = [
  ['belc', ['belc', 'ベルク']],
  ['mybasket', ['まいばすけっと', 'マイバスケット']],
  ['itoyokado', ['イトーヨーカドー', 'ito yokado']],
  ['starbucks', ['スターバックス', 'スタバ', 'starbucks']]
].flatMap(([brand, aliases]) => aliases.map(alias => ({brand, alias:merchantReviewKey(alias)})))
  .sort((a,b) => b.alias.length - a.alias.length)

function merchantIdentity(value) {
  const key = merchantReviewKey(value)
  for (const {brand, alias} of merchantBrands) {
    if (!key.startsWith(alias)) continue
    const suffix = key.slice(alias.length)
    // ベルクス (Belx) is a different chain, not a Belc branch.
    if (brand === 'belc' && suffix.startsWith('す')) continue
    if (!suffix) return {key, brand, branch:''}
    // Recognize explicitly formatted Japanese branches; never treat an
    // arbitrary Latin brand extension as a branch of the shorter name.
    if (!/^(?:[\u3400-\u9fff0-9]|[\u3041-\u3096].*(?:店|てん)$)/.test(suffix)) continue
    return {key, brand, branch:suffix.replace(/(?:店|てん)$/, '')}
  }
  return {key, brand:'', branch:''}
}

function sameReviewMerchant(a, b) {
  if (a.key && a.key === b.key) return true
  if (!a.brand || a.brand !== b.brand) return false
  // A card statement may carry only a chain name. If both sides specify
  // different branches, they must not match each other directly.
  return !a.branch || !b.branch || a.branch === b.branch
}

export function duplicateReviewMerchantLabel(group) {
  return [...new Set((Array.isArray(group) ? group : []).map(row => String(row?.merchant || '').trim()).filter(Boolean))].join(' / ')
}

const minutes = value => {
  const match = String(value ?? '').match(/^([01]\d|2[0-3]):([0-5]\d)$/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

const closeInTime = (a, b) => {
  const left = minutes(a.time), right = minutes(b.time)
  // OCR and manual drafts may not carry a purchase time.
  return left === null || right === null || Math.abs(left - right) <= 5
}

export function findLedgerDuplicateGroups(rows) {
  const byPurchase = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.date || ''))) continue
    const merchant = merchantIdentity(row.merchant)
    const amount = Number(row.amount)
    if (!merchant.key || !Number.isSafeInteger(amount) || amount <= 0) continue
    const type = row.type || 'expense'
    if (!['expense', 'income', 'transfer'].includes(type)) continue
    // Start with exact date, type and amount, then compare merchant aliases
    // and available times. Category, notes and payment sources may differ.
    const key = JSON.stringify([row.date, type, amount])
    if (!byPurchase.has(key)) byPurchase.set(key, [])
    byPurchase.get(key).push({row, merchant})
  }

  const duplicates = []
  for (const bucket of byPurchase.values()) {
    if (bucket.length < 2) continue
    // Group connected candidates; two distant timed purchases never match
    // directly, but an untimed row can still be flagged for manual review.
    const visited = new Set()
    for (let i = 0; i < bucket.length; i++) {
      if (visited.has(i)) continue
      const component = [], pending = [i]
      visited.add(i)
      while (pending.length) {
        const index = pending.pop()
        component.push(bucket[index].row)
        for (let j = 0; j < bucket.length; j++) {
          if (!visited.has(j) && sameReviewMerchant(bucket[index].merchant, bucket[j].merchant) && closeInTime(bucket[index].row, bucket[j].row)) {
            visited.add(j)
            pending.push(j)
          }
        }
      }
      if (component.length > 1) duplicates.push(component.sort((a,b) => String(a.time || '').localeCompare(String(b.time || ''))))
    }
  }
  return duplicates.sort((a,b) => b[0].date.localeCompare(a[0].date))
}

const CONFIRMED_DUPLICATES_STORAGE_KEY = 'kakeibo-confirmed-not-duplicates-v1'
const MAX_CONFIRMED_DUPLICATE_GROUPS = 500
const validConfirmation = key => /^v1:[0-9a-f]{16}$/.test(key)

// Bind each confirmation to these exact database entries AND their current
// review-relevant fields. A later edit or a third matching purchase changes
// the signature and surfaces the group for review again.
// Persist a short 64-bit fingerprint instead of merchant names or transaction data.
export function duplicateReviewSignature(group) {
  if (!Array.isArray(group) || group.length < 2 ||
      group.some(row => !Number.isSafeInteger(Number(row?.id)) || Number(row.id) <= 0)) return ''
  const rows = group.map(row => [
    Number(row.id), String(row.date || ''), String(row.time || ''),
    row.type || 'expense', Number(row.amount), duplicateMerchantName(row.merchant),
    String(row.payment_source || ''), String(row.transfer_target || '')
  ]).sort((a, b) => a[0] - b[0])
  const data = JSON.stringify(rows)
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < data.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(data.charCodeAt(i))) * 0x100000001b3n)
  }
  return 'v1:' + hash.toString(16).padStart(16, '0')
}

export function readConfirmedDuplicateGroups(storage = null) {
  try {
    const saved = JSON.parse(storage?.getItem(CONFIRMED_DUPLICATES_STORAGE_KEY) || '[]')
    return new Set(Array.isArray(saved)
      ? saved.filter(key => typeof key === 'string' && validConfirmation(key)).slice(-MAX_CONFIRMED_DUPLICATE_GROUPS)
      : [])
  } catch { return new Set() }
}

export function saveConfirmedDuplicateGroups(keys, storage = null) {
  if (!storage) return false
  try {
    const values = [...keys].filter(key => typeof key === 'string' && validConfirmation(key))
      .slice(-MAX_CONFIRMED_DUPLICATE_GROUPS)
    storage.setItem(CONFIRMED_DUPLICATES_STORAGE_KEY, JSON.stringify(values))
    return true
  } catch { return false }
}
