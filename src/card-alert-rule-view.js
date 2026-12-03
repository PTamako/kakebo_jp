import {cardAlertPeriod} from './card-alert-periods.js'
import {cardAlertRuleEnded,cardAlertJstDay} from './credit-card-alert-settings.js'
export const cardRuleToday=cardAlertJstDay
export function cardRuleStatus(rule,day=cardRuleToday()){
 if(cardAlertRuleEnded(rule,day))return 'ended'
 if(!rule.enabled)return 'paused'
 if(rule.periodType==='custom'&&rule.startDate&&rule.startDate>day)return 'upcoming'
 return 'active'
}
export const CARD_RULE_STATUS_LABELS={active:'集計中',upcoming:'開始前',ended:'終了済み',paused:'停止中'}
export function cardRuleRows(settings,closingDay,day=cardRuleToday()){
 if(!settings)return []
 const rules=[...(settings.primaryDeleted?[]:[{...settings,ruleId:null}]),...(settings.extraRules||[])]
 return rules.map((rule,index)=>{
  const period=cardAlertPeriod(day,rule,closingDay)
  const total=period&&settings.periodTotals?.find(row=>row.ruleId===rule.ruleId&&row.start===period.start&&row.end===period.end)
  const amount=Number.isSafeInteger(total?.amount)&&total.amount>=0?total.amount:null
  return {rule,ruleId:rule.ruleId,key:rule.ruleId||'primary',index,
   name:rule.ruleName?.trim()||'通知ルール '+(index+1),status:cardRuleStatus(rule,day),
   period,amount,
   lower:rule.lowerEnabled?rule.lowerThresholdJpy:null,upper:rule.upperEnabled?rule.upperThresholdJpy:null}
 })
}
export const cardRuleYen=n=>n==null?'—':'¥'+n.toLocaleString('ja-JP')
export const cardRulePeriodLabel=period=>period?period.start.replaceAll('-','/')+' ～ '+period.end.replaceAll('-','/'):'期間未設定'

const statusOrder={active:0,upcoming:1,paused:2,ended:3}
export const sortCardRuleRows=rows=>[...rows].sort((a,b)=>statusOrder[a.status]-statusOrder[b.status]||
 (a.status==='ended'?(b.period?.end||'').localeCompare(a.period?.end||''):(a.period?.start||'').localeCompare(b.period?.start||''))||a.index-b.index)
