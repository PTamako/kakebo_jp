// Production dependency graph and first-visit smoke. Run with locally installed
// Playwright, like mobile-browser-smoke.mjs; --graph-only needs only build deps.
// KAKEIBO_PERF_ROOT/OUT support frozen before/after builds with identical deps.
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'
import {build,preview} from 'vite'

const root=resolve(process.env.KAKEIBO_PERF_ROOT||fileURLToPath(new URL('..',import.meta.url)))
const outDir=process.env.KAKEIBO_PERF_OUT||await mkdtemp(join(tmpdir(),'kakeibo-page-loading-'))
const reportOnly=process.argv.includes('--report-only')
const pageSources=['src/pages/StatisticsPage.vue','src/pages/AssetsPage.vue',
 'src/pages/ManagementPage.vue','src/FamilyMemberWorkspace.vue']
let server,browser
try{
 const built=await build({root,logLevel:'warn',build:{outDir,emptyOutDir:true,manifest:true}})
 const chunks=(Array.isArray(built)?built:[built]).flatMap(x=>x.output).filter(x=>x.type==='chunk')
 const byFile=new Map(chunks.map(x=>[x.fileName,x]))
 const entry=chunks.find(x=>x.isEntry&&x.facadeModuleId?.endsWith('/index.html'))
 assert.ok(entry,'production HTML entry must exist')
 const eager=new Set()
 function include(file){
  if(eager.has(file))return
  eager.add(file)
  for(const next of byFile.get(file)?.imports||[])include(next)
 }
 include(entry.fileName)
 const owningChunk=source=>chunks.find(chunk=>Object.keys(chunk.modules)
  .some(id=>id.replaceAll('\\','/').split('?')[0]===root+'/'+source))
 const pages=Object.fromEntries(pageSources.map(source=>[source,owningChunk(source)?.fileName]))
 const initial=[...eager].map(file=>byFile.get(file)).filter(Boolean)
 const metrics={entryBytes:Buffer.byteLength(entry.code),entryGzipBytes:gzipSync(entry.code).length,
  initialJsBytes:initial.reduce((sum,x)=>sum+Buffer.byteLength(x.code),0),
  initialJsGzipBytes:initial.reduce((sum,x)=>sum+gzipSync(x.code).length,0),
  initialJsFiles:[...eager],pages}
 console.log(JSON.stringify(metrics,null,2))
 if(!reportOnly){
  for(const [source,file] of Object.entries(pages)){
   assert.ok(file,source+' must be present in the production build')
   assert.equal(eager.has(file),false,source+' must not be evaluated by the initial shell')
  }
  const sw=await readFile(join(outDir,'sw.js'),'utf8')
  const manifest=JSON.parse(await readFile(join(outDir,'.vite/manifest.json'),'utf8'))
  for(const chunk of Object.values(manifest)){
   for(const file of [chunk.file,...chunk.css||[]]){
    if(/\.(?:js|css)$/.test(file))assert.ok(sw.includes(file),'PWA must precache '+file)
   }
  }
 }
 if(reportOnly||process.argv.includes('--graph-only'))process.exitCode=0
 else{
  const {webkit,devices}=await import(process.env.KAKEIBO_PLAYWRIGHT_MODULE||'playwright')
  server=await preview({root,logLevel:'error',build:{outDir},preview:{host:'127.0.0.1',port:0}})
  const host='http://127.0.0.1:'+server.httpServer.address().port
  browser=await webkit.launch({executablePath:process.env.KAKEIBO_WEBKIT_EXECUTABLE_PATH||undefined})
  const stats={total:0,count:0,income:0,transferTotal:0,transferCount:0,recordCount:0,
   byDay:[],byCategory:[],byMonth:[],incomeByMonth:[],incomeByCategory:[],
   incomeByMonthCategory:[],paymentMethods:[],periodComparison:null}
  const categories=[{category:'食費',entry_type:'expense',is_default:1,icon:'food'},
   {category:'給与',entry_type:'income',is_default:1,icon:'work'}]
  const actor='11111111-1111-4111-8111-111111111111'
  const memberFile=pages['src/FamilyMemberWorkspace.vue']
  const financePages=pageSources.slice(0,3).map(source=>pages[source])
  async function session(role,{holdAssets=false}={}){
   const context=await browser.newContext({...devices['iPhone 13'],serviceWorkers:'block'})
   const page=await context.newPage(),requests=[],errors=[]
   page.setDefaultTimeout(15000)
   let releaseMe,releaseAsset,releaseWorkspace,loggedOut=false
   const identityReady=new Promise(resolve=>{releaseMe=resolve})
   const assetReady=new Promise(resolve=>{releaseAsset=resolve})
   const workspaceReady=new Promise(resolve=>{releaseWorkspace=resolve})
   await page.addInitScript(()=>{window.alert=()=>{};window.confirm=()=>false;window.prompt=()=>null})
   page.on('pageerror',error=>errors.push(String(error)))
   page.on('console',message=>{
    // Safari reports the deliberately unauthenticated /me response as a
    // resource error. Component exceptions and other failed resources matter.
    if(message.type()==='error'&&!/^Failed to load resource: .*401 \(Unauthorized\)$/.test(message.text()))
     errors.push(message.text())
   })
   page.on('request',request=>requests.push(new URL(request.url()).pathname.slice(1)))
   // Measure document-driven loads, separately from Workbox's background cache.
   await page.route('**/registerSW.js',route=>route.fulfill({contentType:'text/javascript',body:''}))
   if(role==='member')await page.route('**/'+memberFile,async route=>{
    await workspaceReady;await route.continue()
   })
   if(holdAssets)await page.route('**/'+pages['src/pages/AssetsPage.vue'],async route=>{
    await assetReady;await route.continue()
   })
   await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.slice(5)
    let data=[]
    if(path==='homeflow-sso/me'){
     await identityReady
     if(!role||loggedOut)return route.fulfill({status:401,contentType:'application/json',body:'{"ok":false}'})
     data={ok:true,ledger_access:false,identity:{user_id:actor,household_id:'test-household',role,
      display_name:role==='member'?'テストメンバー':'テスト管理者'}}
    }else if(path==='homeflow-sso/logout'){loggedOut=true;data={ok:true}}
    else if(path==='app-state')data={}
    else if(path==='stats')data=stats
    else if(path==='receipts')data={ok:true,items:[]}
    else if(path==='category-source')data=categories
    else if(path==='payment-sources')data=[{name:'現金',is_default:1,is_archived:0,source_type:'standard',stat_group:'card'}]
    else if(path==='variable-recurring')data={plans:[],bills:[]}
    else if(path==='prepaid-assets')data={cards:[],latestUsage:null,latestCharge:null}
    else if(path==='investment-portfolio')data={holdings:[],plans:[],prices:[]}
    else if(path.startsWith('family-finance/')){
     const endpoint=path.slice('family-finance/'.length)
     data={ok:true,scope:'personal',viewer_user_id:actor,owner_user_id:actor,
      ledger_changed:false,items:[],accounts:[],next_offset:null,next_cursor:null}
     if(endpoint==='accounts')data.account_scope='personal'
     else if(endpoint==='shared/entries')data.ledger_scope='household'
     else if(endpoint==='shared/stats')Object.assign(data,stats,{ledger_scope:'household'})
     else if(endpoint==='personal-document-sbi')Object.assign(data,{transfer_total_jpy:0,transfer_count:0})
     else if(endpoint==='legacy-card-shares')Object.assign(data,{scope:'granted-cards',incoming:[]})
     else if(endpoint==='member-categories')data.defaults=categories
     else if(endpoint==='shared-mutation-requests')data.ledger_scope='member_pending_only'
     else if(endpoint==='prepaid-report')Object.assign(data,{cards:[],latestUsage:null,latestCharge:null})
     else if(endpoint==='manual-holdings')data.holdings=[]
     else if(endpoint==='member-card-usage')Object.assign(data,{scope:'personal-card-usage',month:url.searchParams.get('month')})
    }
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)})
   })
   await page.goto(host,{waitUntil:'domcontentloaded'})
   await page.locator('.homeflow-boot-shell').waitFor()
   for(const file of [...financePages,memberFile])assert.ok(!requests.includes(file),'unverified identity loaded '+file)
   releaseMe()
   if(role==='member'){
    await page.getByRole('status').filter({hasText:'画面を読み込んでいます…'}).waitFor()
    assert.equal(await page.locator('.bottom-nav,.member-shell').count(),0)
    releaseWorkspace()
   }
   if(role)await page.locator('.bottom-nav').waitFor()
   else await page.getByRole('button',{name:'HomeFlow でログイン',exact:true}).waitFor()
   return {context,page,requests,errors,releaseAsset}
  }
  for(const role of [null,'owner','member']){
   const {context,page,requests,errors}=await session(role)
   try{
    for(const file of financePages)assert.ok(!requests.includes(file),'first screen loaded '+file)
    assert.equal(requests.includes(memberFile),role==='member','only verified members load their workspace')
    if(role){
     const nav=page.getByRole('navigation',{name:'メインメニュー'})
     for(const [name,selector,source] of [['統計','.stats-page',pageSources[0]],
      ['残高','.assets-page',pageSources[1]],['管理','.finance-tools',pageSources[2]]]){
      assert.ok(!requests.includes(pages[source]),source+' loaded before first navigation')
      await nav.getByRole('button',{name,exact:true}).click()
      await page.locator(selector).waitFor()
      assert.ok(requests.includes(pages[source]),source+' was not fetched on first navigation')
     }
     if(role==='member'){
      const fixed=owningChunk('src/MemberFixedCosts.vue').fileName
      assert.ok(!requests.includes(fixed),'member fixed-cost editor loaded before opening its section')
      await page.getByRole('group',{name:'管理項目'}).getByRole('button',{name:'固定費',exact:true}).click()
      await page.locator('.member-fixed-costs').waitFor()
      assert.ok(requests.includes(fixed))
      await page.getByRole('group',{name:'管理項目'}).getByRole('button',{name:'積立',exact:true}).click()
      await page.locator('.finance-investment-panel .sbi-portfolio').waitFor()
     }
     await page.getByRole('group',{name:'管理項目'}).getByRole('button',{name:'その他',exact:true}).click()
     await page.locator('.finance-tools').evaluate(el=>{el.dataset.visitCheck='preserved'})
     const before=requests.length
     await nav.getByRole('button',{name:'統計',exact:true}).click()
     await page.locator('.stats-page').waitFor()
     await nav.getByRole('button',{name:'管理',exact:true}).click()
     await page.locator('.finance-tools').waitFor()
     assert.equal(await page.locator('.finance-tools').getAttribute('data-visit-check'),'preserved')
     assert.equal(await page.getByRole('group',{name:'管理項目'}).getByRole('button',{name:'その他',exact:true}).getAttribute('aria-pressed'),'true')
     assert.ok(!requests.slice(before).some(file=>financePages.includes(file)),'revisiting pages must reuse loaded modules')
    }
    assert.equal(await page.locator('[data-startup-error],[data-runtime-error]').count(),0)
    assert.deepEqual(errors,[])
    console.log('WebKit first visits and identity gate:',role||'logged out','passed')
   }finally{await context.close()}
  }
  const pending=await session('owner',{holdAssets:true})
  try{
   await pending.page.getByRole('navigation',{name:'メインメニュー'}).getByRole('button',{name:'残高',exact:true}).click()
   await pending.page.locator('.family-account-menu summary').click()
   await pending.page.evaluate(()=>{window.confirm=()=>true})
   await pending.page.getByRole('button',{name:'退出家庭身份',exact:true}).click()
   await pending.page.getByRole('button',{name:'HomeFlow でログイン',exact:true}).waitFor()
   pending.releaseAsset()
   await pending.page.waitForLoadState('networkidle')
   assert.equal(await pending.page.locator('.assets-page,.bottom-nav,.member-shell').count(),0)
   assert.ok(!pending.requests.includes('api/investment-portfolio'),'late page load must not mount after logout')
   assert.deepEqual(pending.errors,[])
   console.log('WebKit logout during a pending lazy page: passed')
  }finally{pending.releaseAsset();await pending.context.close()}
 }
}finally{
 await browser?.close()
 if(server)await new Promise(resolve=>server.httpServer.close(resolve))
 if(!process.env.KAKEIBO_PERF_OUT)await rm(outDir,{recursive:true,force:true})
}
