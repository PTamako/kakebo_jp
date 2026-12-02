import test from 'node:test'
import assert from 'node:assert/strict'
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
