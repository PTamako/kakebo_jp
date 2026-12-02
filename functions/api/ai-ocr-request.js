// Bound actual bytes, including chunked bodies with no Content-Length.
// These helpers never retain or log receipt images or provider response bodies.
export const OCR_MAX_MULTIPART_BYTES = 5 * 1024 * 1024
export const OCR_UPLOAD_TIMEOUT_MS = 60000

export class OcrBoundaryError extends Error {
  constructor(code, status, message) {
    super(message)
    this.name = 'OcrBoundaryError'
    this.code = code
    this.status = status
  }
}

export async function readBoundedOcrBytes(source, maxBytes, signal) {
  const reader = source.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks = []
  let length = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('Read aborted')
      const { done, value } = await reader.read()
      if (signal?.aborted) throw signal.reason || new Error('Read aborted')
      if (done) break
      length += value.byteLength
      if (length > maxBytes) throw new OcrBoundaryError('body_too_large', 413, '画像サイズが大きすぎます')
      chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export async function withOcrDeadline(work, timeoutMs, timeoutError) {
  const controller = new AbortController()
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // Cancellation is best effort; it does not establish that inference cost is zero.
      controller.abort(timeoutError)
      reject(timeoutError)
    }, timeoutMs)
  })
  try {
    // Race also bounds bindings that ignore cancellation. Never retry this work.
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), deadline])
  } finally {
    clearTimeout(timer)
  }
}

export async function readAiOcrFormData(request, { maxBytes = OCR_MAX_MULTIPART_BYTES, timeoutMs = OCR_UPLOAD_TIMEOUT_MS } = {}) {
  if (Number(request.headers.get('content-length')) > maxBytes) {
    void request.body?.cancel().catch(() => {})
    throw new OcrBoundaryError('body_too_large', 413, '画像サイズが大きすぎます')
  }
  const contentType = request.headers.get('content-type') || ''
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    void request.body?.cancel().catch(() => {})
    throw new OcrBoundaryError('input', 400, '画像を読み込めませんでした')
  }
  const timeoutError = new OcrBoundaryError('upload_timeout', 408, '画像の送信がタイムアウトしました')
  return withOcrDeadline(async signal => {
    const bytes = await readBoundedOcrBytes(request, maxBytes, signal)
    try {
      return await new Response(bytes, { headers: { 'content-type': contentType } }).formData()
    } catch {
      throw new OcrBoundaryError('input', 400, '画像を読み込めませんでした')
    }
  }, timeoutMs, timeoutError)
}
