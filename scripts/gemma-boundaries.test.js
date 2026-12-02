import test from 'node:test'
import assert from 'node:assert/strict'
import { gemmaImageBase64, runGemmaInference, gemmaFailure, GEMMA_MODEL, GEMMA_MAX_RESPONSE_BYTES } from '../functions/api/gemma-ocr.js'
import { readAiOcrFormData, OCR_MAX_MULTIPART_BYTES } from '../functions/api/ai-ocr-request.js'
import { familyMemberAiOcr } from '../functions/api/family-finance/member-ai-ocr.js'

const origin = 'https://kakeibo.example'
const user = { user_id: 'test-member', role: 'member' }
const makeUpload = () => {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'receipt.png')
  form.append('mode', 'receipt')
  return new Request(origin + '/api/family-finance/ai-ocr', { method: 'POST', headers: { origin }, body: form })
}
function quotaDb() {
  let attempts = 0
  return {
    get attempts() { return attempts },
    prepare(sql) { return { bind(...params) { return { sql, params } } } },
    async batch(statements) {
      assert.equal(statements.length, 2)
      assert.match(statements[1].sql, /attempts=attempts\+1/)
      attempts++
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }]
    },
  }
}

test('typed-byte image encoding preserves every byte, including a full 4 MiB image and padding boundaries', () => {
  for (const length of [1, 2, 3, 24575, 24576, 24577, 4 * 1024 * 1024]) {
    const bytes = Uint8Array.from({ length }, (_, i) => i % 251)
    assert.equal(gemmaImageBase64(bytes.buffer), Buffer.from(bytes).toString('base64'))
  }
})

test('multipart OCR accepts a valid upload without Content-Length and preserves the image', async () => {
  const request = makeUpload()
  assert.equal(request.headers.get('content-length'), null)
  const form = await readAiOcrFormData(request)
  assert.equal(form.get('mode'), 'receipt')
  assert.equal(form.get('image').type, 'image/png')
  assert.deepEqual(new Uint8Array(await form.get('image').arrayBuffer()), new Uint8Array([1, 2, 3]))
})

test('oversized chunked multipart is canceled before reserving quota or invoking a model', async () => {
  let cancelled = false, sent = 0, calls = 0
  const stream = new ReadableStream({
    pull(controller) {
      sent += 65536
      controller.enqueue(new Uint8Array(65536))
      if (sent > OCR_MAX_MULTIPART_BYTES + 65536) controller.close()
    },
    cancel() { cancelled = true },
  })
  const request = new Request(origin + '/api/family-finance/ai-ocr', {
    method: 'POST', duplex: 'half', body: stream,
    headers: { origin, 'content-type': 'multipart/form-data; boundary=test' },
  })
  const db = quotaDb()
  const response = await familyMemberAiOcr(request, { DB: db, AI: { run() { calls++ } } }, new URL(request.url), user, ['ai-ocr'])
  assert.equal(response.status, 413)
  assert.equal(cancelled, true)
  assert.equal(calls, 0)
  assert.equal(db.attempts, 0)
})

test('stalled upload has one deadline and cancels its reader without starting inference', async () => {
  let cancelled = false
  const request = new Request(origin, {
    method: 'POST', duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=test' },
    body: new ReadableStream({ cancel() { cancelled = true } }),
  })
  await assert.rejects(readAiOcrFormData(request, { timeoutMs: 10 }), error => error.code === 'upload_timeout')
  assert.equal(cancelled, true)
})

test('raw Workers AI response is bounded and receives only safe attribution tags', async () => {
  let options
  const text = await runGemmaInference({ async run(model, _input, value) {
    assert.equal(model, GEMMA_MODEL)
    options = value
    return Response.json({ response: '店名: テスト\n合計: 100' })
  } }, { messages: [] }, 'receipt')
  assert.equal(text, '店名: テスト\n合計: 100')
  assert.equal(options.returnRawResponse, true)
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(options.tags, ['app:kakeibo', 'feature:ocr', 'mode:receipt', 'trigger:user'])
})

test('oversized AI response is canceled before JSON parsing and is never retried', async () => {
  let calls = 0, cancelled = false
  const ai = { async run() {
    calls++
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(GEMMA_MAX_RESPONSE_BYTES + 1)) },
      cancel() { cancelled = true },
    }), { headers: { 'content-type': 'application/json' } })
  } }
  await assert.rejects(runGemmaInference(ai, {}, 'receipt'), error => error.code === 'response_too_large')
  assert.equal(cancelled, true)
  assert.equal(calls, 1)
})

test('unresponsive AI binding gets one inference, cancellation signal and unknown completion status', async () => {
  let calls = 0, signal
  const ai = { run(_model, _input, options) {
    calls++
    signal = options.signal
    return new Promise(() => {})
  } }
  let failure
  try { await runGemmaInference(ai, {}, 'receipt', { timeoutMs: 10 }) }
  catch (error) { failure = gemmaFailure(error) }
  assert.equal(calls, 1)
  assert.equal(signal.aborted, true)
  assert.equal(failure.code, 'timeout')
  assert.equal(failure.inference_status, 'unknown')
  assert.equal(failure.automatic_retries, 0)
})

test('the same inference deadline includes a provider body that stalls after headers', async () => {
  let calls = 0, cancelled = false
  const ai = { async run() {
    calls++
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"response":"')) },
      cancel() { cancelled = true },
    }))
  } }
  await assert.rejects(runGemmaInference(ai, {}, 'statement', { timeoutMs: 10 }), error => error.code === 'timeout')
  assert.equal(cancelled, true)
  assert.equal(calls, 1)
})

test('member OCR failure retains quota, reports no automatic retry and excludes provider receipt data from logs', async t => {
  const receiptText = 'PRIVATE RECEIPT 2026-12-02 CARD 1234'
  const logs = []
  t.mock.method(console, 'error', (...args) => logs.push(args))
  let calls = 0
  const db = quotaDb(), request = makeUpload()
  const response = await familyMemberAiOcr(request, { DB: db, AI: { async run() {
    calls++
    throw new Error('429 Capacity temporarily exceeded: ' + receiptText)
  } } }, new URL(request.url), user, ['ai-ocr'])
  const body = await response.json()
  assert.equal(response.status, 502)
  assert.equal(body.code, 'capacity')
  assert.equal(body.automatic_retries, 0)
  assert.match(body.request_id, /^[a-f0-9-]{36}$/)
  assert.equal(calls, 1)
  assert.equal(db.attempts, 1)
  assert.equal(JSON.stringify(logs).includes(receiptText), false)
  assert.equal(JSON.stringify(body).includes(receiptText), false)
})

test('member OCR passes successful bounded output with a request ID and elapsed time', async () => {
  const db = quotaDb(), request = makeUpload()
  const response = await familyMemberAiOcr(request, {
    DB: db, AI: { async run() { return Response.json({ response: '店名: テスト\n合計: 100' }) } },
  }, new URL(request.url), user, ['ai-ocr'])
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.text, '店名: テスト\n合計: 100')
  assert.equal(body.engine, 'gemma4')
  assert.ok(Number.isInteger(body.duration_ms) && body.duration_ms >= 0)
  assert.equal(db.attempts, 1)
})
