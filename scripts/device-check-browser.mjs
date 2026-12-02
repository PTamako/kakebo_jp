import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { webkit, devices } from 'playwright'

const files = new Map([
  ['/device-check.html', ['text/html; charset=utf-8', await readFile(new URL('../public/device-check.html', import.meta.url))]],
  ['/device-check.js', ['application/javascript; charset=utf-8', await readFile(new URL('../public/device-check.js', import.meta.url))]]
])
let sessionStatus = 401
let validSession = true
const methods = []
const server = createServer((request, response) => {
  methods.push(request.method)
  if (request.url === '/device-check-sw.js') {
    response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' })
    response.end(`self.addEventListener('install', event => event.waitUntil(
      caches.open('workbox-precache-device-fixture').then(cache => cache.put(
        '/index.html?__WB_REVISION__=verified-fixture',
        new Response('<main>offline shell fixture</main>', {headers:{'Content-Type':'text/html; charset=utf-8'}})
      )).then(() => self.skipWaiting())
    )); self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));`)
    return
  }
  if (request.url === '/api/homeflow-sso/me') {
    response.writeHead(sessionStatus, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify(sessionStatus === 200 ? {
      ok: validSession, ledger_access: false,
      identity: { user_id: 'private-fixture-user', display_name: 'Private fixture name' }, token: 'must-not-export'
    } : { error: 'SSO_NOT_AUTHENTICATED' }))
    return
  }
  const file = files.get(request.url)
  if (!file) { response.writeHead(404); response.end(); return }
  response.writeHead(200, {
    'Content-Type': file[0],
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'"
  })
  response.end(file[1])
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await webkit.launch({ headless: true, executablePath: process.env.KAKEIBO_WEBKIT_EXECUTABLE_PATH || undefined })
try {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 320, height: 780 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:' + server.address().port + '/device-check.html')
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('existing-kakeibo-draft-fixture', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('drafts', 'readwrite')
      tx.objectStore('drafts').put('preserve-existing-draft', 'original')
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => reject(tx.error)
    }
  }))
  await page.locator('#run-check').click()
  await page.locator('#notice').filter({ hasText: '自動確認が完了' }).waitFor()
  assert.equal(await page.locator('#automatic-results > div').count(), 5)
  assert.equal(await page.locator('input[data-check]:checked').count(), 0, 'automation must not certify physical-device checks')
  assert.match(await page.locator('#automatic-results').textContent(), /専用の一時データを保存して読み戻せました/)
  assert.match(await page.locator('#automatic-results').textContent(), /ログインしてから再確認/)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the diagnosis fits a 320px phone')
  assert.equal(await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('existing-kakeibo-draft-fixture', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result, read = db.transaction('drafts').objectStore('drafts').get('original')
      read.onsuccess = () => { db.close(); resolve(read.result) }
      read.onerror = () => reject(read.error)
    }
  })), 'preserve-existing-draft', 'diagnosis must leave unrelated draft data untouched')

  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/device-check-sw.js')
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }))
  })
  assert.equal(await page.evaluate(async () => Boolean(await caches.match('/index.html'))), false, 'fixture must reproduce Workbox revision cache keys')
  sessionStatus = 200
  await page.locator('#run-check').click()
  await page.locator('#notice').filter({ hasText: '自動確認が完了' }).waitFor()
  assert.match(await page.locator('#automatic-results').textContent(), /ログイン接続を確認できました/)
  assert.match(await page.locator('#automatic-results').textContent(), /起動画面の保存を確認できました/, 'a real controller and revisioned HTML cache must be recognized')
  await page.locator('[data-check="installed-launch"]').check()
  const downloadPromise = page.waitForEvent('download')
  await page.locator('#download-report').click()
  const download = await downloadPromise
  const raw = await readFile(await download.path(), 'utf8')
  const report = JSON.parse(raw)
  assert.equal(report.format, 'kakeibo-device-readiness')
  assert.equal(report.automaticChecks.length, 5)
  assert.equal(report.manualChecks.find(item => item.id === 'installed-launch').state, 'user_confirmed')
  assert.equal(report.manualChecks.filter(item => item.state === 'pending').length, 5)
  assert.doesNotMatch(raw, /private-fixture-user|Private fixture name|must-not-export|token|display_name/)

  validSession = false
  await page.locator('#run-check').click()
  await page.locator('#notice').filter({ hasText: '自動確認が完了' }).waitFor()
  assert.match(await page.locator('#automatic-results').textContent(), /ログイン状態の応答を確認できませんでした/)

  sessionStatus = 503
  await page.locator('#run-check').click()
  await page.locator('#notice').filter({ hasText: '自動確認が完了' }).waitFor()
  assert.match(await page.locator('#automatic-results').textContent(), /一時的に利用できません/)
  assert.deepEqual([...new Set(methods)], ['GET'], 'diagnosis must not write to server APIs')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('Device readiness WebKit passed: storage isolation, 401/200/503 states, private-data-free export, manual evidence stays explicit, 320px layout')
} finally {
  await browser.close()
  await new Promise(resolve => server.close(resolve))
}
