// Shared by the editor and the owner-only API so disabled preferences round-trip.
import {ALERT_PERIOD_TYPES,validAlertDate} from './card-alert-periods.js'
const cleanText=(s,max)=>typeof s==='string'&&s.length<=max&&!/[\x00-\x1f]/.test(s)
// Keep at most ten non-expired rules. Expired custom ranges retain their
// identity and history in the existing bounded JSON column; no schema rewrite.
export const MAX_LIVE_CARD_ALERT_RULES=10
export const MAX_EXTRA_CARD_ALERT_RULES=39
export const CARD_ALERT_CONFIG_MAX_LENGTH=18000
export const cardAlertJstDay=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10)
export const cardAlertRuleEnded=(rule,day=cardAlertJstDay())=>rule?.periodType==='custom'&&validAlertDate(rule.endDate)&&rule.endDate<day
export const countLiveCardAlertRules=(value,day=cardAlertJstDay())=>[...(value?.primaryDeleted?[]:[value]),...(Array.isArray(value?.extraRules)?value.extraRules:[])].filter(rule=>!cardAlertRuleEnded(rule,day)).length
export const canAddCardAlertRule=(value,day=cardAlertJstDay())=>(value?.extraRules?.length||0)<MAX_EXTRA_CARD_ALERT_RULES&&countLiveCardAlertRules(value,day)<MAX_LIVE_CARD_ALERT_RULES
export const defaultCardAlertPeriodConfig=()=>({periodType:'yearly',startDate:'',endDate:'',ruleName:'',primaryDeleted:false,extraRules:[]})
export function cardAlertPeriodConfig(value={}){
 return {periodType:value.periodType??'yearly',startDate:value.startDate??'',endDate:value.endDate??'',
  ruleName:value.ruleName??'',primaryDeleted:value.primaryDeleted===true,extraRules:value.extraRules??[]}
}
export function parseCardAlertPeriodConfig(raw){
 if(raw==null)return defaultCardAlertPeriodConfig()
 const value=JSON.parse(raw)
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_credit_card_alert_config')
 return cardAlertPeriodConfig(value)
}
export function cardAlertRuleSettings(value){
 return {enabled:value.enabled,lowerEnabled:value.lowerEnabled,lowerThresholdJpy:value.lowerThresholdJpy,
  upperEnabled:value.upperEnabled,upperThresholdJpy:value.upperThresholdJpy,
  cycleStartMonth:value.cycleStartMonth,cycleStartDay:value.cycleStartDay,...cardAlertPeriodConfig(value),extraRules:[]}
}
const validPeriod=value=>{
 const cfg=cardAlertPeriodConfig(value)
 return ALERT_PERIOD_TYPES.includes(cfg.periodType)&&cleanText(cfg.ruleName,60)&&
  typeof cfg.startDate==='string'&&typeof cfg.endDate==='string'&&
  (cfg.periodType==='custom'?validAlertDate(cfg.startDate)&&validAlertDate(cfg.endDate)&&cfg.startDate<=cfg.endDate&&
   Date.parse(cfg.endDate)-Date.parse(cfg.startDate)<=3659*86400000:cfg.startDate===''&&cfg.endDate==='')&&
  (cfg.periodType==='yearly'?validCreditCardAlertAnchor(value.cycleStartMonth,value.cycleStartDay):
   value.cycleStartMonth===1&&Number.isInteger(value.cycleStartDay)&&value.cycleStartDay>=1&&value.cycleStartDay<=31&&
   (cfg.periodType==='monthly'||value.cycleStartDay===1))
}

export const validPaymentSourceName=name=>typeof name==='string'&&name.trim().length>0&&
 name.length<=80&&!/[\x00-\x1f]/.test(name)
const amountOK=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000
export const creditCardAlertDefaults=()=>({enabled:false,lowerEnabled:true,
 lowerThresholdJpy:100000,upperEnabled:true,upperThresholdJpy:300000,
 cycleStartMonth:10,cycleStartDay:11,version:0,...defaultCardAlertPeriodConfig()})
export const validCreditCardAlertAnchor=(month,day)=>Number.isInteger(month)&&month>=1&&month<=12&&
 Number.isInteger(day)&&day>=1&&day<=[31,29,31,30,31,30,31,31,30,31,30,31][month-1]
function validCreditCardAlertRule(value){
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&typeof value.enabled==='boolean'&&
  typeof value.lowerEnabled==='boolean'&&typeof value.upperEnabled==='boolean'&&
  amountOK(value.lowerThresholdJpy)&&amountOK(value.upperThresholdJpy)&&
  (value.lowerEnabled?value.lowerThresholdJpy>0:value.lowerThresholdJpy===0)&&
  (value.upperEnabled?value.upperThresholdJpy>0:value.upperThresholdJpy===0)&&
  (!value.enabled||value.lowerEnabled||value.upperEnabled)&&
  (!value.lowerEnabled||!value.upperEnabled||value.lowerThresholdJpy<value.upperThresholdJpy)&&
  validPeriod(value)
}
export function validCreditCardAlertSettings(value){
 if(!validCreditCardAlertRule(value))return false
 const rules=cardAlertPeriodConfig(value).extraRules
 return Array.isArray(rules)&&rules.length<=MAX_EXTRA_CARD_ALERT_RULES&&
  rules.every(rule=>validCreditCardAlertRule(rule)&&typeof rule.ruleId==='string'&&/^[a-f0-9]{32}$/.test(rule.ruleId)&&
   (rule.extraRules===undefined||(Array.isArray(rule.extraRules)&&!rule.extraRules.length)))&&
  new Set(rules.map(rule=>rule.ruleId)).size===rules.length&&
  countLiveCardAlertRules(value)<=MAX_LIVE_CARD_ALERT_RULES&&
  JSON.stringify(canonicalCardAlertPeriodConfig(value)).length<=CARD_ALERT_CONFIG_MAX_LENGTH
}
export function canonicalCardAlertPeriodConfig(value){
 const cfg=cardAlertPeriodConfig(value)
 return {...cfg,extraRules:Array.isArray(cfg.extraRules)?cfg.extraRules.map(rule=>({
  ruleId:rule.ruleId,...cardAlertRuleSettings(rule)})):cfg.extraRules}
}
export const creditCardAlertFields=['enabled','lowerEnabled','lowerThresholdJpy','upperEnabled',
 'upperThresholdJpy','cycleStartMonth','cycleStartDay']
export const sameCreditCardAlertSettings=(a,b)=>!!a&&!!b&&creditCardAlertFields.every(key=>a[key]===b[key])&&
 JSON.stringify(canonicalCardAlertPeriodConfig(a))===JSON.stringify(canonicalCardAlertPeriodConfig(b))
export function creditCardAlertDraft({enabled,lower,upper,month,day,periodType='yearly',startDate='',endDate='',ruleName='',primaryDeleted=false,extraRules=[]}){
 const lowerSet=String(lower).trim()!=='',upperSet=String(upper).trim()!==''
 return {enabled:!!enabled,lowerEnabled:lowerSet,lowerThresholdJpy:lowerSet?Number(lower):0,
  upperEnabled:upperSet,upperThresholdJpy:upperSet?Number(upper):0,
  cycleStartMonth:periodType==='yearly'?Number(month):1,cycleStartDay:periodType==='yearly'||periodType==='monthly'?Number(day):1,
  periodType,startDate:periodType==='custom'?startDate:'',endDate:periodType==='custom'?endDate:'',ruleName,primaryDeleted:primaryDeleted===true,extraRules}
}
export const validCreditCardAlertDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number(value.slice(0,4))>=1&&Number(value.slice(0,4))<=9998&&
 !Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value
const anchorDate=(year,month,day)=>{
 const end=new Date(0);end.setUTCFullYear(year,month,0)
 const date=new Date(0);date.setUTCFullYear(year,month-1,Math.min(day,end.getUTCDate()))
 return date.toISOString().slice(0,10)
}
export function cardSpendingPeriod(day,month,startDay){
 if(!validCreditCardAlertDay(day)||!validCreditCardAlertAnchor(month,startDay))return null
 const year=Number(day.slice(0,4)),startYear=day<anchorDate(year,month,startDay)?year-1:year
 if(startYear<1)return null
 const start=anchorDate(startYear,month,startDay),nextStart=anchorDate(startYear+1,month,startDay)
 return {start,end:new Date(Date.parse(nextStart+'T00:00:00Z')-86400000).toISOString().slice(0,10)}
}
