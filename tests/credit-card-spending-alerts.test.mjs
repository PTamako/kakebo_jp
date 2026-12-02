import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {cardSpendingPeriod,validCreditCardAlertSettings} from '../functions/api/credit-card-spending-alerts.js'

test('annual cycle uses the configured start date and ends the day before next year',()=>{
 assert.deepEqual(cardSpendingPeriod('2026-10-10',10,11),{start:'2025-10-11',end:'2026-10-10'})
 assert.deepEqual(cardSpendingPeriod('2026-10-11',10,11),{start:'2026-10-11',end:'2027-10-10'})
 assert.deepEqual(cardSpendingPeriod('2027-02-01',10,11),{start:'2026-10-11',end:'2027-10-10'})
})
test('custom annual start dates are validated and lower must be below upper',()=>{
 const valid={enabled:true,lowerEnabled:true,lowerThresholdJpy:100000,
  upperEnabled:true,upperThresholdJpy:300000,cycleStartMonth:10,cycleStartDay:11}
 assert.equal(validCreditCardAlertSettings(valid),true)
 assert.equal(validCreditCardAlertSettings({...valid,lowerThresholdJpy:300000}),false)
 assert.equal(validCreditCardAlertSettings({...valid,cycleStartDay:32}),false)
 assert.equal(validCreditCardAlertSettings({...valid,lowerThresholdJpy:0}),false)
})

test('private projection checks active owner identity and returns live expense totals',async()=>{
 const {privateCreditCardSpendingAlertSnapshot}=await import('../functions/api/credit-card-spending-alerts.js')
 const sql=[]
 const db={prepare(query){
  sql.push(query)
  return {bind(...args){this.args=args;return this},
   async first(){
    if(query.includes('homeflow_identity_links'))return {ok:1}
    if(query.includes('SUM(amount)')){
     assert.deepEqual(this.args,['楽天カード','2026-10-11','2026-12-02'])
     return {amount:125000}
    }
    throw Error('unexpected first query')
   },
   async all(){return {results:[{payment_source:'楽天カード',enabled:1,lower_enabled:1,
    lower_threshold_jpy:100000,upper_enabled:1,upper_threshold_jpy:300000,
    cycle_start_month:10,cycle_start_day:11,version:3,name:'楽天カード'}]}}
  }
 }}
 const response=await privateCreditCardSpendingAlertSnapshot({DB:db},{
  householdId:'household',ownerUserId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',day:'2026-12-02'
 })
 assert.equal(response.status,200)
 const body=await response.json()
 assert.equal(body.items[0].amount,125000)
 assert.equal(body.items[0].periodStart,'2026-10-11')
 assert.equal(body.items[0].periodEnd,'2027-10-10')
 assert.ok(sql.some(query=>query.includes("type='expense'")))
})
test('private projection denies an inactive or unrelated identity before reading cards',async()=>{
 const {privateCreditCardSpendingAlertSnapshot}=await import('../functions/api/credit-card-spending-alerts.js')
 let queries=0
 const db={prepare(){queries++;return {bind(){return this},async first(){return null}}}}
 const response=await privateCreditCardSpendingAlertSnapshot({DB:db},{
  householdId:'household',ownerUserId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',day:'2026-12-02'
 })
 assert.equal(response.status,403)
 assert.equal(queries,1)
})
test('settings writes require the verified original owner before touching D1',async()=>{
 const {handleCreditCardAlertSettings}=await import('../functions/api/credit-card-spending-alerts.js')
 let queries=0
 const db={prepare(){queries++;throw Error('must not query')}}
 const response=await handleCreditCardAlertSettings(db,new Request('https://kakeibo.invalid/api/credit-card-spending-alerts',{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({})
 }), 'POST',{verified:false})
 assert.equal(response.status,403)
 assert.equal(queries,0)
})

test('card editor exposes per-card thresholds and a configurable annual cycle',()=>{
 const sheet=readFileSync(new URL('../src/MobileCardEditorSheet.vue',import.meta.url),'utf8')
 const parent=readFileSync(new URL('../src/FinanceTools.vue',import.meta.url),'utf8')
 for(const text of ['信用卡消费金额提醒','消费下限','消费上限','年度统计周期','cycleStartMonth','cycleStartDay'])
  assert.ok(sheet.includes(text),text)
 assert.match(parent,/credit-card-spending-alerts\?name=/)
 assert.match(parent,/method:'POST',body:JSON\.stringify\(\{name:payload\.oldName\|\|name,settings:alertSettings\}\)/)
})

test('leap-day annual anchor clamps to February 28 in non-leap years',()=>{
 assert.deepEqual(cardSpendingPeriod('2025-02-28',2,29),{start:'2025-02-28',end:'2026-02-27'})
 assert.deepEqual(cardSpendingPeriod('2024-02-28',2,29),{start:'2023-02-28',end:'2024-02-28'})
 assert.equal(cardSpendingPeriod('2025-02-29',2,29),null)
})
