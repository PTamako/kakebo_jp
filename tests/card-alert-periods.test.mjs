import test from 'node:test'
import assert from 'node:assert/strict'
import {cardAlertPeriod,cardAlertSnapshotPeriods,cardAlertHistoryPeriods,validAlertDate} from '../src/card-alert-periods.js'
const rule=(periodType,extra={})=>({periodType,cycleStartMonth:10,cycleStartDay:11,...extra})
test('custom periods are inclusive, do not start early, and stop after a bounded completion window',()=>{
 const custom=rule('custom',{startDate:'2026-11-16',endDate:'2026-12-15'})
 const expected={start:'2026-11-16',end:'2026-12-15'}
 assert.deepEqual(cardAlertSnapshotPeriods('2026-11-15',custom),[])
 assert.deepEqual(cardAlertSnapshotPeriods('2026-11-16',custom),[expected])
 assert.deepEqual(cardAlertSnapshotPeriods('2026-12-15',custom),[expected])
 assert.deepEqual(cardAlertSnapshotPeriods('2026-12-16',custom),[expected])
 assert.deepEqual(cardAlertSnapshotPeriods('2026-12-22',custom),[expected])
 assert.deepEqual(cardAlertSnapshotPeriods('2026-12-23',custom),[])
 assert.deepEqual(cardAlertHistoryPeriods('2027-01-10',custom),[expected])
 assert.equal(cardAlertPeriod('2026-12-02',rule('custom',{startDate:'2026-12-03',endDate:'2026-12-02'})),null)
 assert.equal(validAlertDate('2026-02-29'),false)
})
test('monthly and billing dates work across short months and December',()=>{
 assert.deepEqual(cardAlertPeriod('2026-02-28',rule('monthly',{cycleStartDay:31})),
  {start:'2026-02-28',end:'2026-03-30'})
 assert.deepEqual(cardAlertPeriod('2026-12-15',rule('monthly',{cycleStartDay:16})),
  {start:'2026-11-16',end:'2026-12-15'})
 assert.deepEqual(cardAlertPeriod('2026-12-16',rule('billing'),15),
  {start:'2026-12-16',end:'2027-01-15'})
 assert.deepEqual(cardAlertPeriod('2026-12-15',rule('billing'),15),
  {start:'2026-11-16',end:'2026-12-15'})
 assert.deepEqual(cardAlertPeriod('2026-02-28',rule('billing'),0),
  {start:'2026-02-01',end:'2026-02-28'})
 assert.deepEqual(cardAlertSnapshotPeriods('2026-12-16',rule('billing'),15),[
  {start:'2026-12-16',end:'2027-01-15'},{start:'2026-11-16',end:'2026-12-15'}])
})
test('annual leap anchors and early years remain correct',()=>{
 assert.deepEqual(cardAlertPeriod('2025-02-28',rule('yearly',{cycleStartMonth:2,cycleStartDay:29})),
  {start:'2025-02-28',end:'2026-02-27'})
 assert.deepEqual(cardAlertPeriod('0099-03-01',rule('yearly',{cycleStartMonth:2,cycleStartDay:29})),
  {start:'0099-02-28',end:'0100-02-27'})
 assert.deepEqual(cardAlertHistoryPeriods('2026-12-16',rule('monthly',{cycleStartDay:16}),0,2),[
  {start:'2026-12-16',end:'2027-01-15'},{start:'2026-11-16',end:'2026-12-15'}])
})
