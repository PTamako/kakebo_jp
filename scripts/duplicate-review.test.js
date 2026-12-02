import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {findLedgerDuplicateGroups,duplicateMerchantName,duplicateReviewMerchantLabel,duplicateReviewSignature,duplicateReviewReason} from '../src/duplicate-review.js'

const first = {
  id:101, date:'2026-10-28', time:'12:37', amount:311, type:'expense',
  merchant:'まいばすけっと 南小岩8丁目店', category:'饮食料品',
  payment_source:'QUICPay', note:'レシート読み取り',
}
const second = {
  id:102, date:'2026-10-28', time:'12:37', amount:'311', type:'expense',
  merchant:'まいばすけっと南小岩8丁目店', category:'飲食料品',
  payment_source:'', note:'', raw:'OCRからの別明細',
}
const groups = entries => findLedgerDuplicateGroups(entries)

test('screenshot: ¥311 same shop/date/time appears as one duplicate group despite spaces',()=>{
  const result=groups([{id:100,date:'2026-10-28',time:'21:05',amount:643,merchant:'ベルク高砂店',type:'expense'},first,second])
  assert.equal(result.length,1)
  assert.deepEqual(result[0].map(row=>row.id),[101,102])
  assert.equal(result[0][0].date,'2026-10-28')
})

test('fullwidth, incidental spaces and Japanese letter width do not hide duplicate shops',()=>{
  assert.equal(duplicateMerchantName('まいばすけっと　南小岩８丁目店'),duplicateMerchantName('まいばすけっと南小岩8丁目店'))
  assert.equal(groups([{...first,merchant:'まいばすけっと　南小岩８丁目店'},second]).length,1)
})

test('near times and unknown OCR time still show candidates for human review',()=>{
  assert.equal(groups([first,{...second,time:'12:42'}]).length,1)
  assert.equal(groups([first,{...second,time:''}]).length,1)
  assert.equal(groups([first,{...second,time:null}]).length,1)
})

test('distant times, other dates, amounts and different merchants with different categories do not match',()=>{
  assert.equal(groups([first,{...second,time:'13:15'}]).length,0)
  assert.equal(groups([first,{...second,date:'2026-10-29'}]).length,0)
  assert.equal(groups([first,{...second,amount:312}]).length,0)
  assert.equal(groups([first,{...second,merchant:'別のスーパー',category:'交通費'}]).length,0)
  assert.equal(groups([first,{...second,type:'income'}]).length,0)
})

test('several groups are separated and ordered by most recent date',()=>{
  const earlier={...first,id:210,date:'2026-10-01',merchant:'ローソン',time:'09:00',amount:200}
  const matches=groups([earlier,{...earlier,id:211,time:'09:03'},first,second,{...earlier,id:212,time:'18:00'}])
  assert.equal(matches.length,2)
  assert.equal(matches[0][0].date,'2026-10-28')
  assert.equal(matches[1].length,2)
})

test('review helper does not mutate D1 rows or use strict backup transactionKey',()=>{
  const records=[first,second].map(row=>Object.freeze({...row}))
  const before=JSON.stringify(records)
  const found=groups(records)
  assert.equal(found.length,1)
  assert.equal(JSON.stringify(records),before)
  assert.strictEqual(found[0][0],records[0])
  const component=readFileSync(new URL('../src/FinanceTools.vue',import.meta.url),'utf8')
  const helper=readFileSync(new URL('../src/duplicate-review.js',import.meta.url),'utf8')
  assert.match(component,/computed\(\(\) => findLedgerDuplicateGroups\(rows\.value\)\)/)
  assert.match(component,/:on-open-duplicates="\(\)=>refreshDuplicateReview/)
  assert.match(component,/function refreshDuplicateReview\(event\)/)
  assert.match(component,/v-if="busy"/)
  assert.match(component,/重複候補を確認中/)
  assert.doesNotMatch(helper,/DELETE FROM|UPDATE entries|props\.api|fetch\(/)
  assert.match(component,/prepareRestoreRows\(rows\.value,backup\.entries\)/)
})

const belcReceipt = {id:301,date:'2026-12-01',time:'21:48',amount:235,type:'expense',
  merchant:'Belc 葛飾高砂店',category:'飲食料品',note:'商品'}
const belcStatement = {id:302,date:'2026-12-01',time:'',amount:'235',type:'expense',
  merchant:'ベルク',category:'飲食料品',payment_source:'カード'}

test('reported screenshot: same day and ¥235 with English branch and Japanese chain name',()=>{
  const result=groups([belcReceipt,belcStatement])
  assert.equal(result.length,1)
  assert.deepEqual(result[0].map(r=>r.id).sort(),[301,302])
  assert.match(duplicateReviewMerchantLabel(result[0]),/Belc 葛飾高砂店/)
  assert.match(duplicateReviewMerchantLabel(result[0]),/ベルク/)
  assert.equal(duplicateReviewReason(result[0]),'店舗・金額一致')
})

test('known aliases match shortened card statements without changing the stored merchant names',()=>{
  const variants=[
    ['ベルク葛飾高砂店','ＢＥＬＣ'],
    ['まいばすけっと南小岩8丁目','マイバスケット'],
    ['イトーヨーカドー高砂店','イトーヨーカドー'],
    ['イトーヨーカドータカサゴテン','イトーヨーカドー'],
    ['スターバックス新宿店','スタバ']
  ]
  for(const [left,right] of variants){
    const pair=[{...belcReceipt,merchant:left},{...belcStatement,merchant:right}]
    const before=JSON.stringify(pair)
    assert.equal(groups(pair).length,1,left+' / '+right)
    assert.equal(JSON.stringify(pair),before)
  }
  assert.notEqual(duplicateMerchantName(belcReceipt.merchant),duplicateMerchantName(belcStatement.merchant),
    'existing confirmation fingerprints continue to distinguish the stored merchant names')
  assert.equal(duplicateReviewSignature([belcReceipt,belcStatement]),
    duplicateReviewSignature([belcStatement,belcReceipt]))
})

test('same date, amount and expense category with differing merchants is a weak review candidate only',()=>{
  for(const merchant of ['ベルクス葛飾高砂店','Belx','ローソン','ベルク松戸店']){
    const pair=groups([belcReceipt,{...belcStatement,merchant}])
    assert.equal(pair.length,1,merchant)
    assert.equal(duplicateReviewReason(pair[0]),'金額・分類一致（店舗要確認）',merchant)
    assert.equal(groups([belcReceipt,{...belcStatement,merchant,category:'交通費'}]).length,0)
  }
  for(const changes of [{date:'2026-12-02'},{amount:236},{type:'income'},{time:'15:30'}])
    assert.equal(groups([belcReceipt,{...belcStatement,...changes}]).length,0,JSON.stringify(changes))
  assert.equal(groups([belcReceipt,{...belcStatement,merchant:'ベルク葛飾高砂店',time:'21:50'}]).length,1)
})

test('weak category matches never merge stronger groups or replace their confirmation signatures',()=>{
  const third={...belcStatement,id:303,merchant:'ローソン'}
  const strong=groups([belcReceipt,belcStatement])[0]
  const results=groups([belcReceipt,belcStatement,third])
  assert.equal(results.length,3)
  assert.equal(duplicateReviewSignature(results[0]),duplicateReviewSignature(strong))
  assert.equal(duplicateReviewReason(results[0]),'店舗・金額一致')
  assert.ok(results.slice(1).every(g=>g.length===2&&duplicateReviewReason(g)==='金額・分類一致（店舗要確認）'))
})

test('owner and household review share the advisory detector without widening data access',()=>{
  const member=readFileSync(new URL('../src/FamilyMemberWorkspace.vue',import.meta.url),'utf8')
  const owner=readFileSync(new URL('../src/FinanceTools.vue',import.meta.url),'utf8')
  assert.match(member,/const memberDuplicateGroups=computed\(\(\)=>findLedgerDuplicateGroups\(\s*sharedEntries\.value\.filter\(e=>e&&\['expense','income'\]\.includes\(e\.type\)&&!e\.pending_approval\)/)
  assert.match(owner,/computed\(\(\) => findLedgerDuplicateGroups\(rows\.value\)\)/)
  assert.match(member,/\{\{duplicateReviewMerchantLabel\(group\)\}\}/)
  assert.match(owner,/\{\{duplicateReviewMerchantLabel\(group\)\}\}/)
  assert.match(member,/\{\{duplicateReviewReason\(group\)\}\}/)
  assert.match(owner,/\{\{duplicateReviewReason\(group\)\}\}/)
})
