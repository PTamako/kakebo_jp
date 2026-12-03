// Browser smoke for installed-PWA-sized displays. Requires playwright locally.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {webkit,devices} from 'playwright'
const host='http://127.0.0.1:5173'
const server=spawn('npm',['run','dev','--','--host','127.0.0.1','--port','5173'],{stdio:['ignore','pipe','pipe'],detached:true})
let logs=''
server.stdout.on('data',x=>{logs+=String(x)})
server.stderr.on('data',x=>{logs+=String(x)})
let browser
// Regression for iPhone Safari's native calendar/month value being stuck at
// the top of the field when it is forced to display:block or padded vertically.
async function assertNativeTemporalLayout(input,label,width) {
  const metrics=await input.evaluate(el=>{
    const style=getComputedStyle(el)
    const rect=el.getBoundingClientRect()
    return {display:style.display,top:parseFloat(style.paddingTop),
      bottom:parseFloat(style.paddingBottom),height:rect.height,width:rect.width}
  })
  // WebKit may report computed display:flex for an input declared inline-flex.
  // Either flex layout is valid; block layout is the top-aligned regression.
  assert.ok(['flex','inline-flex'].includes(metrics.display),
    label+' must keep Safari native flex layout at '+width+'px (got '+metrics.display+')')
  assert.equal(metrics.top,0,label+' must have zero top padding at '+width+'px')
  assert.equal(metrics.bottom,0,label+' must have zero bottom padding at '+width+'px')
  assert.ok(metrics.height>=44 && metrics.width>0,label+' must remain touch-sized at '+width+'px')
}
try{
  let ready=false
  for(let i=0;i<50;i++){
    try{const result=await fetch(host);if(result.ok){ready=true;break}}catch{}
    await new Promise(r=>setTimeout(r,300))
  }
  assert.equal(ready,true,'Vite server failed: '+logs.slice(-1500))
  browser=await webkit.launch({executablePath:process.env.KAKEIBO_WEBKIT_EXECUTABLE_PATH||undefined})
  for(const width of [320,375,390,430]){
    const context=await browser.newContext({...devices['iPhone 13'],viewport:{width,height:780}})
    const page=await context.newPage()
    page.setDefaultTimeout(10000)
    page.setDefaultNavigationTimeout(10000)
    console.log('WebKit viewport',width)
    // Disable native blocking dialogs in the unauthenticated smoke scenario.
    // Playwright WebKit may otherwise close a pending dialog with its page.
    await page.addInitScript(() => {
      window.alert=()=>{}
      window.confirm=()=>false
      window.prompt=()=>null
    })
    page.on('dialog',dialog=>{void dialog.dismiss().catch(()=>{})})
    const errors=[]
    page.on('pageerror',error=>errors.push(String(error)))
    await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:'{"error":"authentication required"}'}))
    await page.goto(host,{waitUntil:'domcontentloaded',timeout:10000})
    await page.locator('#app').waitFor()
    await page.waitForTimeout(500)
    const result=await page.evaluate(()=>({
      hasApp:document.querySelector('#app')?.childElementCount>0,
      startupError:!!document.querySelector('[data-startup-error]'),
      overflow:document.documentElement.scrollWidth-innerWidth
    }))
    assert.equal(result.hasApp,true,'No application root at '+width)
    assert.equal(result.startupError,false,'Startup failure at '+width)
    assert.ok(result.overflow<=2,'Horizontal page overflow '+result.overflow+'px at '+width)
    assert.deepEqual(errors,[],'Browser JS error at '+width)
    await context.close()
  }
  // Exercise the actual logged-in page tree with synthetic, non-sensitive
  // financial data. The original unauthenticated test cannot catch management
  // form overflow or tab navigation regressions.
  for(const width of [320,375,390,402,430]){
    const context=await browser.newContext({...devices['iPhone 13'],viewport:{width,height:780}})
    await context.addInitScript(() => {
      sessionStorage.setItem('kakeibo-device-session','f'.repeat(64))
      window.alert=()=>{};window.confirm=()=>false;window.prompt=()=>null
    })
    const page=await context.newPage()
    page.setDefaultTimeout(10000)
    const errors=[]
    const cardEdits=[],cardAdds=[]
    const alertWrites=[],alertSettings=new Map()
    const variableToday=new Date(Date.now()+32400000).toISOString().slice(0,10)
    const variableMonth=offset=>{
      const [year,month]=variableToday.slice(0,7).split('-').map(Number)
      return new Date(Date.UTC(year,month-1+offset,1)).toISOString().slice(0,7)
    }
    const variablePlanId='11111111-1111-4111-8111-111111111112'
    const variablePlans=[{id:variablePlanId,name:'オクトパスエナジー',
      category:'日用品',paymentSource:'現金',startMonth:variableMonth(-3),
      intervalMonths:1,budgetJpy:9000,enabled:true}]
    const variableBills=[
      {planId:variablePlanId,periodMonth:variableMonth(-3),status:'posted',amountJpy:2900,
        expenseDate:variableMonth(-3)+'-10',postedEntryId:2,sourceType:'manual'},
      {planId:variablePlanId,periodMonth:variableMonth(-1),status:'draft',amountJpy:3100,
        expenseDate:variableToday,sourceType:'document'},
      {planId:variablePlanId,periodMonth:variableMonth(0),status:'draft',amountJpy:4200,
        expenseDate:variableToday,sourceType:'document'},
      {planId:variablePlanId,periodMonth:variableMonth(1),status:'draft',amountJpy:4800,
        expenseDate:variableMonth(1)+'-01',sourceType:'manual'}
    ]
    const variableRequests=[],variableWrites=[],ledgerWrites=[]
    const cardRequests=[],requestRecords=new Map()
    page.on('request',request=>{
      const url=new URL(request.url())
      if(!/^\/api\/(?:payment-sources|credit-card-spending-alerts|family-finance\/legacy-card-shares)(?:\/|$)/.test(url.pathname))return
      const record={method:request.method(),path:url.pathname+url.search,status:'pending'}
      cardRequests.push(record);requestRecords.set(request,record)
    })
    page.on('response',response=>{
      const record=requestRecords.get(response.request())
      if(record)record.status=response.status()
    })
    page.on('requestfailed',request=>{
      const record=requestRecords.get(request)
      if(record)record.status=request.failure()?.errorText||'request failed'
    })
    let failAlertRead=false,conflictCardSave=false
    const defaultAlerts=name=>({name,alertId:null,enabled:false,lowerEnabled:true,lowerThresholdJpy:100000,
      upperEnabled:true,upperThresholdJpy:300000,cycleStartMonth:10,cycleStartDay:11,version:0})
    const cards=[
      {name:'現金',is_default:1,is_archived:0,source_type:'standard',stat_group:'card',closing_day:null},
      {name:'テストカード',is_default:0,is_archived:0,source_type:'standard',stat_group:'card',closing_day:10},
      ...Array.from({length:12},(_,i)=>({name:'サンプルカード'+(i+1),is_default:0,is_archived:0,source_type:'standard',stat_group:'card',closing_day:10}))
    ]
    page.on('pageerror',error=>errors.push(String(error)))
    await page.route('**/api/**',async route=>{
      const u=new URL(route.request().url())
      const p=u.pathname.replace(/^\/api\//,'')
      if(p.startsWith('variable-recurring'))variableRequests.push({
        method:route.request().method(),path:p+u.search})
      if(p==='entries'&&route.request().method()!=='GET')ledgerWrites.push(route.request().postDataJSON())
      let data=[]
      // Production startup now requires a verified HomeFlow /me response.
      // Test only: use a synthetic identity, never a legacy device token.
      if(p==='homeflow-sso/me')data={ok:true,ledger_access:false,
        identity:{user_id:'11111111-1111-4111-8111-111111111111',
          household_id:'test-household',role:'owner',display_name:'テスト管理者'}}
      else if(p==='app-state')data={}
      else if(p==='receipts'&&route.request().method()==='GET'&&u.searchParams.has('ids')){
        // Reproduce the reported outage: receipt metadata may be unavailable
        // even when the user never uploaded any photo. Ledger navigation and
        // editing must not display a misleading image-upload failure.
        return route.fulfill({status:503,contentType:'application/json',
          body:JSON.stringify({error:'R2での画像操作に失敗しました。元の画像は削除しないでください'})})
      }
      else if(p==='receipts'&&route.request().method()==='GET')data={ok:true,items:[]}
      else if(p==='payment-sources'&&route.request().method()==='GET')data=cards
      else if(p==='credit-card-spending-alerts'&&route.request().method()==='GET'){
        if(failAlertRead)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'通知設定を取得できません'})})
        const name=u.searchParams.get('name')
        data=alertSettings.get(name)||defaultAlerts(name)
      }
      else if(p==='credit-card-spending-alerts'&&route.request().method()==='POST'){
        const body=route.request().postDataJSON(),prior=alertSettings.get(body.name)||defaultAlerts(body.name)
        assert.equal(body.expectedVersion,prior.version,'alert saves must send the displayed version')
        const saved={...body.settings,name:body.name,alertId:prior.alertId||'a'.repeat(32),version:prior.version+1}
        alertWrites.push(body);alertSettings.set(body.name,saved)
        data={ok:true,version:saved.version,settings:saved}
      }
      else if(p==='payment-sources'&&route.request().method()==='POST'){
        const body=route.request().postDataJSON()
        cardAdds.push(body)
        cards.push({name:body.name,is_default:0,is_archived:0,source_type:body.sourceType,stat_group:body.statGroup,closing_day:null})
        data={ok:true}
      }
      else if(p==='payment-sources/update'&&route.request().method()==='POST'){
        const body=route.request().postDataJSON()
        if(conflictCardSave)return route.fulfill({status:409,contentType:'application/json',
          body:JSON.stringify({error:'通知設定が別の端末で変更されました。再読み込みしてください',code:'alert_version_conflict'})})
        cardEdits.push(body)
        const card=cards.find(c=>c.name===body.oldName)
        if(card){
          card.name=body.name
          card.source_type=body.sourceType
          card.stat_group=body.statGroup
          if(body.closingDay!==undefined)card.closing_day=body.closingDay
        }
        data={ok:true,changed:true,name:body.name}
        const prior=alertSettings.get(body.oldName)||defaultAlerts(body.oldName)
        if(body.alertSettings){
          assert.equal(body.alertExpectedVersion,prior.version)
          const saved={...body.alertSettings,name:body.name,alertId:prior.alertId||'a'.repeat(32),version:prior.version+1}
          alertSettings.delete(body.oldName);alertSettings.set(body.name,saved)
          data.alertSettings=saved
        }else if(alertSettings.has(body.oldName)){
          alertSettings.delete(body.oldName);alertSettings.set(body.name,{...prior,name:body.name})
        }
      }
      else if(p==='category-source')data=[
        {category:'日用品',display_name:'日用品',entry_type:'expense',is_default:1,icon:'daily',sort_order:1},
        {category:'工资',display_name:'給与',entry_type:'income',is_default:1,icon:'work',sort_order:2},
        {category:'投資・資産移動',display_name:'資産移動',entry_type:'transfer',is_default:1,icon:'savings',sort_order:3}
      ]
      else if(p==='entries')data=[{id:1,date:new Date().toLocaleDateString('sv-SE'),
        time:'12:00',type:'expense',amount:1234,category:'日用品',
        merchant:'テスト商店',payment_source:'テストカード',note:'',raw:''}]
      else if(p==='stats')data={total:1234,count:1,income:0,transferTotal:0,transferCount:0,recordCount:1,
        byDay:[{date:new Date().toLocaleDateString('sv-SE'),amount:1234}],
        byCategory:[{category:'日用品',amount:1234}],byMonth:[],incomeByMonth:[],incomeByCategory:[],
        incomeByMonthCategory:[],paymentMethods:[],periodComparison:null}
      else if(p==='custom-rules')data=[{keyword:'テスト商店',category:'日用品'}]
      else if(p==='merchant-payment-rules')data=[{keyword:'テスト商店',payment_source:'テストカード'}]
      else if(p==='entry-years')data=[{year:String(new Date().getFullYear()),count:1}]
      else if(p==='job-health')data=[]
      else if(p==='variable-recurring'&&route.request().method()==='GET')data={
        plans:variablePlans,bills:variableBills,postedPeriods:[],reviewStartMonth:variableMonth(-3)
      }
      else if(p==='variable-recurring/'+variablePlanId+'/bill'&&route.request().method()==='POST'){
        const body=route.request().postDataJSON()
        variableWrites.push({action:'save',body})
        const existing=variableBills.find(b=>b.periodMonth===body.periodMonth)
        assert.notEqual(existing?.status,'posted','the UI must not edit a posted bill')
        const draft={...existing,...body,planId:variablePlanId,status:'draft',sourceType:'manual'}
        if(existing)Object.assign(existing,draft)
        else variableBills.push(draft)
        data={ok:true,status:'draft'}
      }
      else if(p==='variable-recurring/'+variablePlanId+'/confirm'&&route.request().method()==='POST'){
        const body=route.request().postDataJSON()
        const bill=variableBills.find(b=>b.periodMonth===body.periodMonth)
        assert.equal(bill?.status,'draft','only a saved draft may be confirmed')
        assert.ok(bill.amountJpy>0&&bill.expenseDate&&bill.expenseDate<=variableToday)
        variableWrites.push({action:'confirm',body})
        bill.status='posted';bill.postedEntryId=3
        data={ok:true,posted:true,entryId:3}
      }
      else if(p==='prepaid-assets')data={cards:[],latestUsage:null,latestCharge:null}
      else if(p==='investment-portfolio')data={month:u.searchParams.get('month'),
        holdings:[],plans:[],prices:[],transfers:[],valuation:{value:0,pnl:0},
        reconciliation:{monthly_amount:0,registered:0,planned_difference:0,unregistered:0,funded:0,pending:0}}
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)})
    })
    await page.goto(host,{waitUntil:'domcontentloaded'})
    await page.locator('.bottom-nav').waitFor()
    // The purchase history card must align the visible month field with its
    // actions at every supported mobile width, not just avoid page scrolling.
    await page.getByRole('navigation',{name:'メインメニュー'}).getByRole('button',{name:'残高'}).click()
    await page.getByRole('tab',{name:'投資信託',exact:true}).click()
    const historyCard=page.locator('.sbi-investment-activity')
    const purchaseMonth=historyCard.locator('input[type=month]')
    await purchaseMonth.waitFor({state:'visible'})
    const measurePurchaseMonth=()=>historyCard.evaluate(card=>{
      const row=card.querySelector('.sbi-activity-month')
      const label=row.querySelector(':scope > span')
      const picker=row.querySelector('.sbi-activity-month-picker')
      const input=picker.querySelector('input')
      const actions=card.querySelector('.sbi-activity-actions').getBoundingClientRect()
      const c=card.getBoundingClientRect(),r=row.getBoundingClientRect(),l=label.getBoundingClientRect()
      const p=picker.getBoundingClientRect(),i=input.getBoundingClientRect()
      const range=document.createRange()
      range.selectNodeContents(label)
      return {cardRight:c.right,cardLeft:c.left,rowRight:r.right,rowLeft:r.left,
        labelRight:l.right,labelLines:range.getClientRects().length,
        pickerLeft:p.left,pickerRight:p.right,pickerWidth:p.width,pickerHeight:p.height,
        inputLeft:i.left,inputRight:i.right,actionsLeft:actions.left,actionsRight:actions.right,
        hit:document.elementFromPoint(p.left+p.width/2,p.top+p.height/2)===input}
    })
    const checkPurchaseMonth=layout=>{
      const detail=' at '+width+'px: '+JSON.stringify(layout)
      assert.equal(layout.labelLines,1,'Purchase month label must stay on one line'+detail)
      assert.ok(layout.pickerLeft-layout.labelRight>=7,'Purchase month label must not overlap field'+detail)
      assert.ok(layout.pickerWidth>=100&&layout.pickerHeight>=44,'Purchase month must remain usable'+detail)
      assert.ok(layout.rowLeft>=layout.cardLeft&&layout.rowRight<=layout.cardRight,'Purchase month row must stay inside card'+detail)
      assert.ok(Math.abs(layout.rowLeft-layout.actionsLeft)<=1&&Math.abs(layout.pickerRight-layout.actionsRight)<=1,
        'Purchase month must align with the action row and keep the card padding'+detail)
      assert.ok(layout.pickerRight<=layout.rowRight+1&&layout.inputRight<=layout.pickerRight+1&&layout.inputLeft>=layout.pickerLeft-1,
        'Native month input must stay inside its visible field'+detail)
    }
    await purchaseMonth.scrollIntoViewIfNeeded()
    const purchaseLayout=await measurePurchaseMonth()
    checkPurchaseMonth(purchaseLayout)
    assert.ok(purchaseLayout.hit,'The native month input must receive taps at '+width+'px')
    const selectedMonth=(await purchaseMonth.inputValue())==='2026-01'?'2026-02':'2026-01'
    await Promise.all([
      page.waitForRequest(req=>{const url=new URL(req.url());return req.method()==='GET'&&url.pathname.endsWith('/investment-portfolio')&&url.searchParams.get('month')===selectedMonth}),
      purchaseMonth.fill(selectedMonth)
    ])
    await page.waitForFunction(expected=>document.querySelector('.sbi-activity-month-picker > span')?.textContent===expected,
      selectedMonth.slice(0,4)+'年'+Number(selectedMonth.slice(5,7))+'月')
    assert.equal(await purchaseMonth.inputValue(),selectedMonth,'Month selection must persist')
    checkPurchaseMonth(await measurePurchaseMonth())
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)<=2,
      'Balance page must not overflow at '+width+'px')
    // Keep the comprehensive authenticated management smoke at its original
    // two widths; the additional widths exercise the targeted balance fix.
    if(width!==320&&width!==390){
      assert.deepEqual(errors,[],'Authenticated balance WebKit errors at '+width)
      await context.close()
      continue
    }
    await page.getByRole('navigation',{name:'メインメニュー'}).getByRole('button',{name:'明細'}).click()
    await page.locator('.ledger').first().waitFor()
    await page.waitForTimeout(200)
    assert.equal(await page.getByRole('alert').filter({hasText:'レシート画像の表示状態を確認できません'}).count(),0,
      'A background receipt-index failure must not be shown as an image-upload error')
    await page.getByRole('navigation',{name:'メインメニュー'}).getByRole('button',{name:'統計'}).click()
    await page.locator('.stats-page').waitFor()
    await page.getByRole('navigation',{name:'メインメニュー'}).getByRole('button',{name:'管理'}).click()
    await page.locator('.finance-tools').waitFor()
    // A long card list opens upward from the iPhone bottom edge and filters
    // Japanese half-width katakana against the full-width displayed label.
    const cardPicker=page.locator('.card-main-controls .mobile-choice-trigger')
    await cardPicker.click()
    const choiceSheet=page.getByRole('dialog',{name:'管理するカード'})
    await choiceSheet.waitFor()
    await choiceSheet.getByRole('searchbox',{name:'管理するカードを日本語で検索'}).fill('ﾃｽﾄ')
    assert.equal(await choiceSheet.getByRole('option').count(),1,'Japanese search must filter card names')
    await choiceSheet.getByRole('option',{name:'テストカード'}).click()
    assert.ok((await cardPicker.innerText()).includes('テストカード'))
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'','Closing sheet must unlock page scroll')
    // Adding/editing is a true bottom sheet, never an expanding inline form.
    const panel=page.locator('.finance-panel').filter({hasText:'支払方法・カード管理'}).first()
    const heightBefore=await panel.evaluate(el=>el.getBoundingClientRect().height)
    await page.getByRole('button',{name:'カードを編集'}).click()
    const cardEditor=page.getByRole('dialog',{name:'カードを編集',exact:true})
    await cardEditor.waitFor()
    assert.equal(await page.locator('.card-add-editor').count(),0,'legacy inline add form must be removed')
    assert.ok(Math.abs((await panel.evaluate(el=>el.getBoundingClientRect().height))-heightBefore)<2,
      'opening card sheet must not expand the management page')
    assert.equal(await cardEditor.getByRole('textbox',{name:'カード名'}).inputValue(),'テストカード')
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden')

    // An unsaved edit cannot disappear from a backdrop/close press.
    await cardEditor.getByRole('textbox',{name:'カード名'}).fill('一時的な名前')
    await cardEditor.getByRole('button',{name:'閉じる'}).click()
    assert.equal(await cardEditor.isVisible(),true,'dirty editor should ask before discarding')
    await page.evaluate(()=>{window.confirm=()=>true})
    await cardEditor.getByRole('button',{name:'閉じる'}).click()
    await cardEditor.waitFor({state:'hidden'})
    assert.equal(await cardPicker.innerText().then(x=>x.includes('テストカード')),true)

    // One explicit edit Save changes all draft fields in a single request.
    await page.getByRole('button',{name:'カードを編集'}).click()
    await cardEditor.getByRole('textbox',{name:'カード名'}).fill('テストカード修正')
    await cardEditor.getByRole('button',{name:'ポイント払い'}).click()
    await cardEditor.getByRole('button',{name:/カードの締め日/}).click()
    const closingChoices=page.getByRole('dialog',{name:'カードの締め日'})
    await closingChoices.getByRole('option',{name:'15日'}).click()
    await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
    await cardEditor.waitFor({state:'hidden'})
    assert.equal(cardEdits.length,1,'one Save must issue only one atomic card edit')
    assert.equal(cardEdits[0].name,'テストカード修正')
    assert.equal(cardEdits[0].statGroup,'points')
    assert.equal(cardEdits[0].closingDay,15)
    assert.deepEqual(cardEdits[0].expected,{sourceType:'standard',statGroup:'card',closingDay:10,isArchived:0})
    // Exercise the real credit-card editor; all finance writes here are local mocks.
    let alertStage='read failure remains visible while metadata can be edited'
    try{
      await cardPicker.click()
      await page.getByRole('dialog',{name:'管理するカード'}).getByRole('searchbox').fill('サンプルカード1')
      await page.getByRole('dialog',{name:'管理するカード'}).getByRole('option',{name:'サンプルカード1',exact:true}).click()
      failAlertRead=true
      const [readFailure]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname==='/api/credit-card-spending-alerts'&&
          new URL(response.url()).searchParams.get('name')==='サンプルカード1'&&response.request().method()==='GET'),
        page.getByRole('button',{name:'カードを編集'}).click()
      ])
      assert.equal(readFailure.status(),503,'the failed-read regression must exercise the intended API response')
      await cardEditor.waitFor()
      await cardEditor.getByText(/利用額通知を読み込めません/).waitFor()
      await cardEditor.getByRole('textbox',{name:'カード名'}).fill('通知テストカード')
      await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      assert.equal(alertWrites.length,0,'failed read must not overwrite unknown alert preferences')
      assert.equal(cardEdits.at(-1).alertSettings,undefined,'metadata may save without unknown alert preferences')
      alertStage='loaded preferences start clean and allow a single configured threshold'
      failAlertRead=false
      await page.getByRole('button',{name:'カードを編集'}).click()
      const openPrimary=()=>cardEditor.getByRole('button',{name:'通知ルール 1 を編集',exact:true}).click()
      await openPrimary()
      const enabled=cardEditor.getByRole('checkbox',{name:'通知を有効にする'})
      const lower=cardEditor.getByRole('spinbutton',{name:/下限/})
      const upper=cardEditor.getByRole('spinbutton',{name:/上限/})
      await enabled.waitFor()
      assert.equal(await cardEditor.getByRole('button',{name:'保存',exact:true}).isDisabled(),true,'unchanged alerts should not make the editor dirty')
      await enabled.check();await lower.fill('120000');await upper.fill('')
      await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      assert.equal(alertWrites.at(-1).settings.lowerEnabled,true)
      assert.equal(alertWrites.at(-1).settings.upperEnabled,false,'blank upper threshold should remain disabled')
      alertStage='disabling and reopening preserves threshold preferences'
      await page.getByRole('button',{name:'カードを編集'}).click()
      await openPrimary()
      assert.equal(await lower.inputValue(),'120000');assert.equal(await upper.inputValue(),'')
      await enabled.uncheck();await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      await page.getByRole('button',{name:'カードを編集'}).click()
      await openPrimary()
      assert.equal(await enabled.isChecked(),false)
      assert.equal(await lower.inputValue(),'120000','disabling notifications must preserve the lower threshold after reload')
      assert.equal(await upper.inputValue(),'','the unused threshold must not silently re-enable')
      await enabled.check();await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      alertStage='renaming and changing a threshold retain the draft after a conflict'
      await page.getByRole('button',{name:'カードを編集'}).click()
      await openPrimary()
      await cardEditor.getByRole('textbox',{name:'カード名'}).fill('通知テストカード修正')
      await lower.fill('130000')
      const beforeAlertWrites=alertWrites.length,beforeCardEdits=cardEdits.length
      conflictCardSave=true
      await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.getByRole('alert').filter({hasText:/別の端末で変更/}).waitFor()
      assert.equal(cardEdits.length,beforeCardEdits,'a stale save must not change metadata')
      assert.equal(alertWrites.length,beforeAlertWrites,'combined save must not post alerts separately')
      assert.equal(await cardEditor.getByRole('textbox',{name:'カード名'}).inputValue(),'通知テストカード修正','conflict should retain the editable draft')
      alertStage='retry saves metadata and alerts in one request and reloads them'
      conflictCardSave=false
      await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      assert.equal(cardEdits.length,beforeCardEdits+1,'combined metadata/alerts save should use one request')
      assert.equal(cardEdits.at(-1).alertSettings.lowerThresholdJpy,130000)
      assert.equal(alertWrites.length,beforeAlertWrites)
      await page.getByRole('button',{name:'カードを編集'}).click()
      await openPrimary()
      assert.equal(await lower.inputValue(),'130000')
      alertStage='custom date fields align and fit in the primary and extra rules on iPhone'
      const alertPanel=cardEditor.locator('.card-spending-alert-settings')
      await alertPanel.locator('select').first().selectOption('custom')
      const dayOffset=n=>new Date(Date.now()+9*3600000+n*86400000).toISOString().slice(0,10)
      const firstStart=dayOffset(-15),firstEnd=dayOffset(15),nextStart=dayOffset(16),nextEnd=dayOffset(45)
      const primaryDates=alertPanel.locator('.card-alert-cycle input[type=date]')
      await primaryDates.nth(0).fill(firstStart)
      await primaryDates.nth(1).fill(firstEnd)
      await alertPanel.getByRole('button',{name:'一覧に戻る'}).click()
      await alertPanel.getByRole('button',{name:'＋ 通知ルールを追加'}).click()
      // Primary and additional rules now use the same editor surface.
      const extra=alertPanel
      await extra.locator('select').first().selectOption('custom')
      await extra.getByRole('spinbutton',{name:/上限/}).fill('40000')
      await extra.locator('input[type=date]').nth(0).fill(nextStart)
      await extra.locator('input[type=date]').nth(1).fill(nextEnd)
      for(let i=0;i<4;i++){
        if(i===2){await alertPanel.getByRole('button',{name:'一覧に戻る'}).click();await openPrimary()}
        const dates=alertPanel.locator('input[type=date]')
        assert.equal(await dates.count(),2,'only the selected rule editor is mounted')
        const date=dates.nth(i%2)
        await assertNativeTemporalLayout(date,'カード通知の日付 '+i,width)
        const bounds=await date.evaluate(el=>{
          const rect=el.getBoundingClientRect()
          const label=el.closest('label').getBoundingClientRect()
          const panel=el.closest('.card-spending-alert-settings').getBoundingClientRect()
          const body=el.closest('.card-editor-body')
          return {left:rect.left,right:rect.right,width:rect.width,labelLeft:label.left,
            labelRight:label.right,panelRight:panel.right,overflow:body.scrollWidth-body.clientWidth}
        })
        assert.ok(bounds.left>=bounds.labelLeft-1&&bounds.right<=bounds.labelRight+1&&
          bounds.right<=bounds.panelRight+1&&bounds.overflow<=2,
          'Card alert dates must not overflow their own column at '+width+'px: '+JSON.stringify(bounds))
        assert.ok(bounds.width>=150,'Card alert date must remain comfortably touch-sized at '+width)
      }
      await cardEditor.getByRole('button',{name:'保存',exact:true}).click()
      await cardEditor.waitFor({state:'hidden'})
      assert.equal(alertWrites.at(-1).settings.startDate,firstStart)
      assert.equal(alertWrites.at(-1).settings.endDate,firstEnd)
      assert.equal(alertWrites.at(-1).settings.extraRules[0].endDate,nextEnd)
      await page.getByRole('button',{name:'カードを編集'}).click()
      await openPrimary()
      await cardEditor.locator('.card-alert-cycle input[type=date]').first().waitFor()
      assert.equal(await cardEditor.locator('.card-alert-cycle input[type=date]').first().inputValue(),firstStart)
      await alertPanel.getByRole('button',{name:'一覧に戻る'}).click()
      await alertPanel.getByRole('button',{name:'通知ルール 2 を編集',exact:true}).click()
      assert.equal(await cardEditor.locator('.card-alert-cycle input[type=date]').last().inputValue(),nextEnd)
      await cardEditor.getByRole('button',{name:'閉じる'}).click()
      await cardEditor.waitFor({state:'hidden'})
      alertStage='selected card shows independent live and archived rule totals'
      const savedRuleSettings=alertSettings.get('通知テストカード修正')
      const oldStart=dayOffset(-60),oldEnd=dayOffset(-30)
      const archivedRule={...savedRuleSettings.extraRules[0],ruleId:'c'.repeat(32),ruleName:'終了テスト',startDate:oldStart,endDate:oldEnd}
      savedRuleSettings.extraRules.push(archivedRule)
      savedRuleSettings.periodTotals=[{ruleId:null,start:firstStart,end:firstEnd,amount:18000},
        {ruleId:archivedRule.ruleId,start:oldStart,end:oldEnd,amount:32000}]
      // The editor is configuration-only, even when the API returns totals
      // for both current and archived rules.
      await page.getByRole('button',{name:'カードを編集'}).click()
      await alertPanel.getByRole('button',{name:'通知ルール 1 を編集',exact:true}).waitFor()
      const archivedEditor=alertPanel.locator('.card-alert-history')
      assert.equal(await archivedEditor.evaluate(el=>el.open),false)
      await archivedEditor.locator('summary').click()
      await archivedEditor.getByText('終了テスト',{exact:true}).waitFor()
      const assertNoUsageInEditor=async()=>{
        const text=await alertPanel.textContent()
        assert.ok(!/¥18,000|¥32,000|利用額の集計/.test(text),'Rule totals must only appear in Card Usage')
        assert.equal(await alertPanel.locator('.card-rule-list-amount,.card-alert-total').count(),0)
      }
      await assertNoUsageInEditor()
      await openPrimary()
      await assertNoUsageInEditor()
      await alertPanel.getByRole('button',{name:'一覧に戻る'}).click()
      await alertPanel.locator('.card-alert-history summary').click()
      await alertPanel.getByRole('button',{name:'通知ルール 3 を編集',exact:true}).click()
      await assertNoUsageInEditor()
      await cardEditor.getByRole('button',{name:'閉じる'}).click()
      await cardEditor.waitFor({state:'hidden'})
      const usage=page.locator('.card-billing-panel')
      assert.equal(await usage.locator('.card-usage-summary,.card-rule-usage').count(),0)
      const launcherLayout=await usage.locator('.card-usage-launchers').evaluate(el=>{
        const boxes=[...el.querySelectorAll('button')].map(x=>x.getBoundingClientRect())
        return {count:boxes.length,sameRow:Math.abs(boxes[0].top-boxes[1].top)<2,
         touchSafe:boxes.every(b=>b.height>=44),fit:boxes.at(-1).right<=el.getBoundingClientRect().right+1}
      })
      assert.deepEqual(launcherLayout,{count:2,sameRow:true,touchSafe:true,fit:true})
      assert.equal(await usage.locator('.card-usage-card-select .mobile-choice-trigger').count(),1)
      assert.equal(await usage.getByRole('button',{name:'月別利用額',exact:true}).isEnabled(),false)
      assert.equal(await usage.getByRole('button',{name:'ルール別利用額',exact:true}).isEnabled(),false)
      await usage.locator('.card-usage-card-select .mobile-choice-trigger').click()
      const usagePicker=page.getByRole('dialog',{name:'カード名'})
      await usagePicker.getByRole('searchbox').fill('通知テストカード修正')
      await usagePicker.getByRole('option',{name:'通知テストカード修正',exact:true}).click()
      await usage.getByRole('button',{name:'ルール別利用額',exact:true}).click()
      const rulesSheet=page.getByRole('dialog',{name:'ルール別利用額',exact:true})
      await rulesSheet.waitFor()
      assert.equal(await rulesSheet.locator('input[type=month],.mobile-choice-trigger').count(),0)
      assert.equal(await rulesSheet.locator('.recurring-sheet-title p').textContent(),'通知テストカード修正')
      const ruleUsage=rulesSheet.locator('.card-rule-usage')
      await ruleUsage.getByText('¥18,000',{exact:true}).waitFor()
      // The enclosing bottom sheet already separates its header from the
      // body. The rule list must not add a second line or top spacer.
      const separator=await ruleUsage.evaluate(el=>{
        const style=getComputedStyle(el)
        const heading=el.closest('.recurring-sheet-panel').querySelector('.recurring-sheet-heading')
        const first=el.querySelector('.card-rule-usage-row')
        return {headerBorder:parseFloat(getComputedStyle(heading).borderBottomWidth),
          listBorder:parseFloat(style.borderTopWidth),listPadding:parseFloat(style.paddingTop),
          firstRowOffset:first.getBoundingClientRect().top-el.getBoundingClientRect().top}
      })
      assert.equal(separator.headerBorder,1,'Keep the original bottom-sheet header divider')
      assert.equal(separator.listBorder,0,'Rule list must not add a duplicate divider')
      assert.equal(separator.listPadding,0,'Rule list must not add duplicate top padding')
      assert.ok(Math.abs(separator.firstRowOffset)<1,'Rule list starts at its normal content boundary')
      assert.ok((await ruleUsage.textContent()).includes('開始前'))
      const archived=ruleUsage.locator('.card-rule-usage-archive')
      assert.equal(await archived.evaluate(el=>el.open),false)
      await archived.locator('summary').click()
      await archived.getByText('¥32,000',{exact:true}).waitFor()
      assert.ok(await ruleUsage.evaluate(el=>el.scrollWidth-el.clientWidth)<=2)
      await rulesSheet.getByRole('button',{name:'フォームを閉じる'}).click()
      await rulesSheet.waitFor({state:'hidden'})
      assert.equal(await page.evaluate(()=>document.body.style.overflow),'')
      assert.equal(await usage.locator('.card-rule-usage').count(),0)
    }catch(error){
      const ui=await page.evaluate(()=>({
        picker:document.querySelector('.card-main-controls .mobile-choice-trigger')?.textContent?.trim(),
        dialogs:[...document.querySelectorAll('[role="dialog"]')].map(dialog=>({
          name:dialog.getAttribute('aria-label'),text:dialog.textContent?.trim(),
          inputs:[...dialog.querySelectorAll('input')].map(input=>({
            label:input.getAttribute('aria-label')||input.closest('label')?.textContent?.trim(),
            type:input.type,value:input.value,checked:input.checked,disabled:input.disabled})),
          buttons:[...dialog.querySelectorAll('button')].map(button=>({text:button.textContent?.trim(),disabled:button.disabled}))
        }))
      })).catch(diagnosticError=>({unavailable:String(diagnosticError)}))
      console.error('Credit-card alert regression failed',JSON.stringify({width,stage:alertStage,
        failAlertRead,conflictCardSave,requests:cardRequests.slice(-30),
        savedCards:cardEdits.length,savedAlerts:alertWrites.length,browserErrors:errors,ui},null,2))
      throw error
    }
    await page.getByRole('button',{name:'カードを追加'}).click()
    const addEditor=page.getByRole('dialog',{name:'カードを追加',exact:true})
    await addEditor.waitFor()
    await addEditor.getByRole('textbox',{name:'カード名'}).fill('新しいカード')
    await addEditor.getByRole('button',{name:'プリペイドカード'}).click()
    await addEditor.getByRole('button',{name:'保存',exact:true}).click()
    await addEditor.waitFor({state:'hidden'})
    assert.equal(cardAdds.length,1)
    assert.equal(cardAdds[0].name,'新しいカード')
    assert.equal(cardAdds[0].sourceType,'prepaid')
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'','Card sheets must unlock scroll after save')
    assert.ok(Math.abs((await panel.evaluate(el=>el.getBoundingClientRect().height))-heightBefore)<2)
    await page.locator('.card-billing-panel').getByRole('button',{name:'月別利用額',exact:true}).click()
    const monthlySheet=page.getByRole('dialog',{name:'月別利用額',exact:true})
    await monthlySheet.waitFor()
    assert.equal(await monthlySheet.locator('.card-rule-usage').count(),0)
    await assertNativeTemporalLayout(monthlySheet.locator('.card-usage-summary-month input[type=month]'),'締め月',width)

    // Regression for the owner's ORIGINAL card layout. The shared controls must
    // fit within their two grid cells without the month input overflowing into
    // the adjacent usage amount on any supported iPhone viewport.
    const usageLayout=await monthlySheet.locator('.card-usage-summary').evaluate(el=>{
      const month=el.querySelector('.card-usage-summary-month input').getBoundingClientRect()
      const amount=el.querySelector('.card-usage-summary-amount output').getBoundingClientRect()
      const grid=el.getBoundingClientRect()
      return {monthRight:month.right,amountLeft:amount.left,
        amountRight:amount.right,gridRight:grid.right,
        monthWidth:month.width,amountWidth:amount.width}
    })
    assert.ok(usageLayout.monthWidth>=90 && usageLayout.amountWidth>=90,
      'Card month and amount fields must remain usable at '+width+'px: '+JSON.stringify(usageLayout))
    assert.ok(usageLayout.amountLeft-usageLayout.monthRight>=7,
      'Card month must not overlap the usage amount at '+width+'px: '+JSON.stringify(usageLayout))
    assert.ok(usageLayout.amountRight<=usageLayout.gridRight+1,
      'Usage amount must stay inside the original card width at '+width+'px: '+JSON.stringify(usageLayout))
    // Monthly and rule sheets share the same outer card selection.
    assert.equal(await monthlySheet.locator('.mobile-choice-trigger').count(),0)
    assert.equal(await monthlySheet.locator('.recurring-sheet-title p').textContent(),'通知テストカード修正')
    await monthlySheet.getByRole('button',{name:'この月の利用額を保存'}).waitFor()
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden')
    await monthlySheet.getByRole('button',{name:'フォームを閉じる'}).click()
    await monthlySheet.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'')
    assert.equal(await page.locator('.card-billing-panel .card-usage-summary').count(),0)
    const outerCard=page.locator('.card-billing-panel .card-usage-card-select .mobile-choice-trigger')
    assert.ok((await outerCard.textContent()).includes('通知テストカード修正'))
    await outerCard.click()
    await page.getByRole('dialog',{name:'カード名'}).getByRole('option',{name:'カードを選択',exact:true}).click()
    assert.equal(await page.locator('.card-billing-panel').getByRole('button',{name:'月別利用額',exact:true}).isEnabled(),false)
    assert.equal(await page.locator('.card-billing-panel').getByRole('button',{name:'ルール別利用額',exact:true}).isEnabled(),false)

    // Fixed-expense search spans the panel width and all three statuses stay on one row.
    await page.locator('.finance-section-tabs').getByRole('button',{name:'固定費'}).click()
    const recurringPanel=page.locator('.recurring-plans-panel')
    const disclosure=recurringPanel.locator('.recurring-list-disclosure')
    if(!await disclosure.evaluate(el=>el.open))await recurringPanel.locator('.recurring-list-summary').click()
    const recurringFilters=recurringPanel.locator('.recurring-list-filters')
    await recurringFilters.locator('input[type=search]').waitFor({state:'visible'})
    const filterLayout=await recurringFilters.evaluate(node=>{
      const search=node.querySelector('input[type=search]').getBoundingClientRect()
      const buttons=[...node.querySelectorAll('.mobile-choice-segments > button')]
        .map(el=>el.getBoundingClientRect())
      return {search:{x:search.x,y:search.y,width:search.width,bottom:search.bottom},
        buttons:buttons.map(b=>({x:b.x,y:b.y,width:b.width,height:b.height,right:b.right})),
        panelWidth:node.getBoundingClientRect().width}
    })
    assert.equal(filterLayout.buttons.length,3)
    assert.ok(filterLayout.search.width>=filterLayout.panelWidth-2,
      'Fixed-expense search must fill the width at '+width+'px')
    assert.ok(filterLayout.buttons.every(b=>Math.abs(b.y-filterLayout.buttons[0].y)<2),
      'Fixed-expense statuses must stay on one line at '+width+'px')
    assert.ok(filterLayout.buttons.every(b=>b.y>=filterLayout.search.bottom-1&&b.height>=44),
      'Status buttons must sit below search and be touch safe at '+width+'px')
    assert.ok(filterLayout.buttons[2].right<=filterLayout.search.x+filterLayout.search.width+2,
      'Status filters must fit without horizontal overflow at '+width+'px')

    // Recurrence is a single bottom-sheet dropdown, with independently chosen
    // multiple weekdays/dates. Never expand all frequency options inline.
    const fixedPanel=page.locator('#recurring-cost-panel-fixed')
    const fixedReview=fixedPanel.locator('.recurring-common-review-area')
    await fixedReview.getByRole('button',{name:'未記帳分を確認',exact:true}).waitFor()
    const fixedCardOrder=await fixedPanel.evaluate(node=>{
      const overview=node.querySelector('.recurring-overview')
      const review=node.querySelector('.recurring-common-review-area')
      const list=node.querySelector('.recurring-plans-panel')
      return {overview:!!overview,reviewBeforeList:!!review&&!!list&&review.getBoundingClientRect().bottom<=list.getBoundingClientRect().top+1,
        reviewInPanel:!!review&&review.parentElement===node,reviewBeforeOverview:!!overview&&!!review&&review.getBoundingClientRect().bottom<=overview.getBoundingClientRect().top+1}
    })
    assert.ok(fixedCardOrder.overview&&fixedCardOrder.reviewBeforeList&&fixedCardOrder.reviewInPanel&&fixedCardOrder.reviewBeforeOverview,
      'Fixed review must be above the overview and registered plans at '+width+'px: '+JSON.stringify(fixedCardOrder))
    await page.getByRole('button',{name:/固定費を追加/}).click()
    const fixedSheet=page.getByRole('dialog',{name:'固定費を追加'})
    await fixedSheet.waitFor()
    const recurringForm=fixedSheet.locator('.recurring-manager-panel')
    await assertNativeTemporalLayout(recurringForm.locator('input[type=month]'),'固定費の開始月',width)
    const startMonthLayout=await recurringForm.locator('.recurring-start-month').evaluate(label=>{
      const input=label.querySelector('input[type=month]').getBoundingClientRect()
      const frame=label.getBoundingClientRect()
      const form=label.closest('.recurring-form-layout').getBoundingClientRect()
      const standard=label.closest('.recurring-form-layout')
        .querySelector('.recurring-form-field:not(.recurring-start-month)').getBoundingClientRect()
      return {inputLeft:input.left,inputRight:input.right,inputWidth:input.width,
        frameLeft:frame.left,frameRight:frame.right,
        formLeft:form.left,formRight:form.right,
        standardLeft:standard.left,standardRight:standard.right}
    })
    assert.ok(startMonthLayout.inputWidth>=100,
      'Start month picker must remain readable at '+width+'px: '+JSON.stringify(startMonthLayout))
    assert.ok(startMonthLayout.inputLeft>=startMonthLayout.frameLeft-1 &&
      startMonthLayout.inputRight<=startMonthLayout.frameRight+1,
      'Start month control must stay within its own label at '+width+'px: '+JSON.stringify(startMonthLayout))
    assert.ok(startMonthLayout.frameLeft>=startMonthLayout.formLeft-1 &&
      startMonthLayout.frameRight<=startMonthLayout.formRight+1,
      'Start month label must not escape the form grid at '+width+'px: '+JSON.stringify(startMonthLayout))
    assert.ok(startMonthLayout.inputLeft>=startMonthLayout.standardLeft-2 &&
      startMonthLayout.inputRight<=startMonthLayout.standardRight+2,
      'Start month width must match the other fixed-cost fields at '+width+'px: '+JSON.stringify(startMonthLayout))

    await recurringForm.getByRole('button',{name:/記帳周期：/}).click()
    const cycleSheet=page.getByRole('dialog',{name:'記帳周期'})
    await cycleSheet.getByRole('option',{name:'毎週'}).click()
    await recurringForm.getByRole('button',{name:/記帳する曜日：/}).click()
    const weekdays=page.getByRole('dialog',{name:'記帳する曜日'})
    // Cancel discards the temporary selection, then re-opening starts from
    // the saved plan rather than the abandoned draft.
    await weekdays.getByRole('button',{name:'水曜日'}).click()
    await weekdays.getByRole('button',{name:'閉じる'}).click()
    await weekdays.waitFor({state:'hidden'})
    await recurringForm.getByRole('button',{name:/記帳する曜日：/}).click()
    assert.equal(await weekdays.getByRole('button',{name:'水曜日'}).getAttribute('aria-pressed'),'false')
    await weekdays.getByRole('button',{name:'月曜日'}).click()
    await weekdays.getByRole('button',{name:'金曜日'}).click()
    await weekdays.getByRole('button',{name:'土曜日'}).click()
    await weekdays.getByRole('button',{name:'決定'}).click()
    assert.match(await recurringForm.getByRole('button',{name:/記帳する曜日：/}).innerText(),/金曜日.*土曜日/)
    await recurringForm.getByRole('button',{name:/記帳周期：/}).click()
    await cycleSheet.getByRole('option',{name:'毎年'}).click()
    await recurringForm.getByRole('button',{name:/記帳する日付：/}).click()
    const days=page.getByRole('dialog',{name:'記帳する日付'})
    await days.getByRole('button',{name:'15日'}).click()
    await days.getByRole('button',{name:'決定'}).click()
    assert.match(await recurringForm.getByRole('button',{name:/記帳する日付：/}).innerText(),/1日.*15日/)
    const fixedSheetOverflow=await fixedSheet.evaluate(node=>{
      const body=node.querySelector('.recurring-sheet-content')
      return body.scrollWidth-body.clientWidth
    })
    assert.ok(fixedSheetOverflow<=2,'Fixed bottom sheet content overflow at '+width)
    await fixedSheet.getByRole('button',{name:'キャンセル'}).click()
    await fixedSheet.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'',
      'Closing fixed cost sheet must unlock background scroll at '+width)
    await page.getByRole('tab',{name:'変動金額'}).click()
    assert.equal(await page.locator('.recurring-common-review-area').isVisible(),false,
      'Variable tab must not show the fixed-cost review card')
    await page.getByRole('button',{name:/変動費を追加/}).click()
    const variableSheet=page.getByRole('dialog',{name:'変動費を追加'})
    await variableSheet.waitFor()
    await assertNativeTemporalLayout(variableSheet.locator('input[type=month]'),'変動費の開始月',width)
    const variableMonthLayout=await variableSheet.locator('input[type=month]').evaluate(input=>{
      const i=input.getBoundingClientRect(),l=input.closest('label').getBoundingClientRect()
      return {left:i.left,right:i.right,labelLeft:l.left,labelRight:l.right}
    })
    assert.ok(variableMonthLayout.left>=variableMonthLayout.labelLeft-1 &&
      variableMonthLayout.right<=variableMonthLayout.labelRight+1,
      'Variable month overflow at '+width+': '+JSON.stringify(variableMonthLayout))
    await variableSheet.getByRole('button',{name:'キャンセル'}).click()
    await variableSheet.waitFor({state:'hidden'})
    const variablePlan=page.locator('.variable-costs .plan').first()
    if(await variablePlan.count()){
      await variablePlan.locator('.plan-summary').click()
      await variablePlan.getByRole('button',{name:'請求を確認'}).click()
      const billSheet=page.getByRole('dialog',{name:/請求を確認/})
      await billSheet.waitFor()
      const dateLayout=await billSheet.evaluate(node=>{
        const inputs=[...node.querySelectorAll('input[type=date],input[type=month]')]
        return inputs.map(el=>{
          const i=el.getBoundingClientRect(),l=el.closest('label').getBoundingClientRect()
          return {left:i.left,right:i.right,labelLeft:l.left,labelRight:l.right}
        })
      })
      assert.equal(dateLayout.length,5,'Variable bill must expose the five retained native dates at '+width)
      assert.ok(dateLayout.every(x=>x.left>=x.labelLeft-1&&x.right<=x.labelRight+1),
        'Variable bill date inputs must stay within fields at '+width+': '+JSON.stringify(dateLayout))
      const billOverflow=await billSheet.evaluate(node=>{
        const c=node.querySelector('.recurring-sheet-content')
        return c.scrollWidth-c.clientWidth
      })
      assert.ok(billOverflow<=2,'Variable bill sheet overflow at '+width+': '+billOverflow)
      const footer=await billSheet.locator('.recurring-bill-actions').evaluate(node=>{
        const buttons=[...node.querySelectorAll('button')].map(el=>{
          const r=el.getBoundingClientRect()
          return {text:el.textContent.trim(),top:r.top,left:r.left,right:r.right,bottom:r.bottom}
        })
        return {buttons,
          gridColumns:getComputedStyle(node).gridTemplateColumns,
          contentWidth:node.getBoundingClientRect().width}
      })
      assert.equal(footer.buttons.length,2,'Draft bill must show two actions; close remains in the sheet header at '+width)
      assert.ok(footer.buttons.every(b=>Math.abs(b.top-footer.buttons[0].top)<=1),
        'Bill actions must share one row at '+width+': '+JSON.stringify(footer))
      assert.ok(footer.buttons[0].right<footer.buttons[1].left,
        'The two bill actions must not overlap at '+width)
      assert.equal(await billSheet.locator('.editor .hint').count(),1,
        'Bill should display only one short explanatory message')
      await billSheet.getByRole('button',{name:'フォームを閉じる',exact:true}).click()
      await billSheet.waitFor({state:'hidden'})
    }
    // A variable plan's newest draft must not hide omitted service months or
    // older unposted invoices. Merely reviewing candidates never writes money.
    const variableManager=page.locator('.variable-costs')
    await variableManager.getByRole('button',{name:/未記帳分を確認/}).click()
    const variableReview=page.locator('#variable-unposted-review')
    await variableReview.waitFor()
    const reviewRows=variableReview.locator('.variable-review-item')
    assert.equal(await reviewRows.count(),2,'review must include only missing and unposted historical bills at '+width)
    assert.equal(await variableReview.locator('.variable-review-item[data-period-month="'+variableMonth(0)+'"]').count(),0,'current period belongs to the registered plan')
    assert.equal(await variableReview.locator('.variable-review-item[data-period-month="'+variableMonth(1)+'"]').count(),0,'future period must not appear in historical review')
    const registeredPlan=variableManager.locator('.variable-register-card .plan').filter({hasText:'オクトパスエナジー'})
    assert.ok((await registeredPlan.locator('.plan-month').innerText()).includes(variableMonth(0)))
    if(!await registeredPlan.evaluate(node=>node.open))await registeredPlan.locator('summary').click()
    await registeredPlan.getByRole('button',{name:'請求を確認',exact:true}).click()
    const currentSheet=page.getByRole('dialog',{name:/請求を確認/})
    await currentSheet.waitFor()
    assert.equal(await currentSheet.locator('input[type=month]').inputValue(),variableMonth(0))
    assert.equal(await currentSheet.getByRole('textbox',{name:'実際の請求額（円）'}).inputValue(),'4,200')
    await currentSheet.getByRole('button',{name:'フォームを閉じる',exact:true}).click()
    await currentSheet.waitFor({state:'hidden'})
    assert.equal(await reviewRows.filter({hasText:variableMonth(-3)}).count(),0,
      'a posted service month must not appear as an omission')
    assert.ok(variableRequests.some(r=>r.method==='GET'&&r.path==='variable-recurring?review=1'),
      'review must request complete historical coverage')
    assert.deepEqual(variableWrites,[],'opening an unposted review must remain read-only')
    assert.deepEqual(ledgerWrites,[],'review must not directly create ledger entries')
    const reviewOverflow=await variableReview.evaluate(node=>node.scrollWidth-node.clientWidth)
    assert.ok(reviewOverflow<=2,'Unposted review must fit the '+width+'px screen')
    if(process.env.KAKEIBO_MOBILE_SCREENSHOT_DIR)await variableManager.screenshot({
      path:process.env.KAKEIBO_MOBILE_SCREENSHOT_DIR+'/variable-review-'+width+'.png'})
    const oldDraftRow=variableReview.locator('.variable-review-item[data-period-month="'+variableMonth(-1)+'"]')
    await oldDraftRow.getByRole('button',{name:/下書きを開く/}).click()
    const reviewBillSheet=page.getByRole('dialog',{name:/請求を確認/})
    await reviewBillSheet.waitFor()
    assert.equal(await reviewBillSheet.locator('input[type=month]').inputValue(),variableMonth(-1),
      'review must open the selected old service month, not the newest draft')
    assert.equal(await reviewBillSheet.getByRole('textbox',{name:'実際の請求額（円）'}).inputValue(),'3,100')
    await reviewBillSheet.getByRole('textbox',{name:'実際の請求額（円）'}).fill('3300')
    await reviewBillSheet.getByText('変更内容を保存してから記帳してください。',{exact:true}).waitFor()
    assert.equal(await reviewBillSheet.getByRole('button',{name:'確認して記帳',exact:true}).isDisabled(),true,
      'unsaved amount edits must not confirm the stale saved charge')
    await reviewBillSheet.getByRole('button',{name:'フォームを閉じる',exact:true}).click()
    await reviewBillSheet.waitFor({state:'hidden'})
    const missingRow=variableReview.locator('.variable-review-item[data-period-month="'+variableMonth(-2)+'"]')
    await missingRow.getByRole('button',{name:/請求を入力/}).click()
    await reviewBillSheet.waitFor()
    assert.equal(await reviewBillSheet.locator('input[type=month]').inputValue(),variableMonth(-2))
    assert.equal(await reviewBillSheet.getByRole('textbox',{name:'実際の請求額（円）'}).inputValue(),'',
      'a missing invoice must not use the reference budget as an actual charge')
    assert.deepEqual(variableWrites,[],'opening a missing month must not even save a draft')
    await reviewBillSheet.getByRole('textbox',{name:'実際の請求額（円）'}).fill('3250')
    await reviewBillSheet.getByLabel('記帳日（カード立替日など・変更可能）').fill(variableMonth(-2)+'-12')
    await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/variable-recurring'&&
        response.request().method()==='GET'),
      reviewBillSheet.getByRole('button',{name:'下書きを保存',exact:true}).click()
    ])
    assert.equal(variableWrites.length,1,'saving an invoice must only save one draft')
    assert.equal(variableWrites[0].action,'save')
    assert.equal(variableWrites[0].body.periodMonth,variableMonth(-2))
    assert.equal(variableWrites[0].body.amountJpy,3250)
    assert.equal(variableBills.find(b=>b.periodMonth===variableMonth(-2)).status,'draft')
    await page.evaluate(()=>{window.confirm=()=>true})
    await reviewBillSheet.getByRole('button',{name:'確認して記帳',exact:true}).click()
    await reviewBillSheet.waitFor({state:'hidden'})
    assert.deepEqual(variableWrites.map(w=>w.action),['save','confirm'],
      'only explicit confirmation may record the saved historical invoice')
    assert.equal(variableWrites[1].body.periodMonth,variableMonth(-2))
    assert.equal(await missingRow.count(),0,'confirmed month must disappear from the unposted review')
    assert.equal(await reviewRows.count(),1,'only the other historical unposted invoice must remain after confirmation')
    assert.deepEqual(ledgerWrites,[],'confirmation must use the guarded variable-bill API')
    await variableManager.getByRole('button',{name:/候補を閉じる/}).click()
    await variableReview.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'')
    const recurringOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
    assert.ok(recurringOverflow<=2,'Recurrence bottom-sheet overflow at '+width)

    // Management opens a full bottom panel, not a long inline accordion.
    await page.locator('.finance-section-tabs').getByRole('button',{name:'その他'}).click()
    const appearance=await page.evaluate(()=>{
      const entry=document.querySelector('.merchant-sheet-launch')
      const peer=document.querySelector('.finance-tools details.finance-disclosure')
      const card=getComputedStyle(entry), reference=getComputedStyle(peer)
      return {border:card.borderTopWidth, peerBorder:reference.borderTopWidth,
        background:card.backgroundColor, peerBackground:reference.backgroundColor,
        radius:card.borderTopLeftRadius, peerRadius:reference.borderTopLeftRadius,
        height:entry.getBoundingClientRect().height}
    })
    assert.equal(appearance.border,appearance.peerBorder,'merchant entry must have the same card border')
    assert.equal(appearance.background,appearance.peerBackground,'merchant entry must use the same white card surface')
    assert.equal(appearance.radius,appearance.peerRadius,'merchant entry must use matching rounded corners')
    assert.ok(appearance.height>=64,'merchant entry must remain thumb-friendly')
    await page.locator('.merchant-sheet-launch-button').click()
    const merchantSheet=page.getByRole('dialog',{name:'店舗ルール管理'})
    await merchantSheet.waitFor()
    await merchantSheet.getByRole('searchbox',{name:'店舗ルールを日本語で検索'}).fill('ﾃｽﾄ')
    await merchantSheet.getByRole('button',{name:'テスト商店のルールを編集'}).click()
    const payPicker=merchantSheet.getByRole('button',{name:/支払方法：/})
    await payPicker.click()
    const payChoices=page.getByRole('dialog',{name:'支払方法',exact:true})
    await payChoices.getByRole('option',{name:'現金'}).click()
    await merchantSheet.getByRole('button',{name:'変更を保存'}).click()
    await merchantSheet.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'','Successful Save must close and unlock the merchant sheet')
    // Re-opening must show an empty search; Cancel inside an editor must close
    // the entire sheet as well, without retaining unsaved category/payment.
    await page.locator('.merchant-sheet-launch-button').click()
    await merchantSheet.waitFor()
    assert.equal(await merchantSheet.getByRole('searchbox',{name:'店舗ルールを日本語で検索'}).inputValue(),'')
    await merchantSheet.getByRole('button',{name:'テスト商店のルールを編集'}).click()
    await merchantSheet.getByRole('button',{name:'キャンセル'}).click()
    await merchantSheet.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>document.body.style.overflow),'','Cancel must close and unlock the merchant sheet')
    const merchantOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
    assert.ok(merchantOverflow<=2,'Merchant panel overflow at '+width)

    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
    assert.ok(overflow<=2,'Authenticated '+width+'px layout overflows by '+overflow+'px')
    assert.deepEqual(errors,[],'Authenticated WebKit JS errors at '+width)
    await context.close()
  }
  console.log('Authenticated iPhone-size WebKit synthetic ledger/statistics smoke passed')
  console.log('iPhone-size WebKit smoke passed (320/375/390/430px)')
}finally{
  await browser?.close()
  try{process.kill(-server.pid,'SIGTERM')}catch{}
  server.stdout.destroy()
  server.stderr.destroy()
  server.unref()
}
