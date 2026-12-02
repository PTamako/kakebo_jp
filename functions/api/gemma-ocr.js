// No receipt images or extracted payment data are persisted on the server.
import { OcrBoundaryError, readBoundedOcrBytes, withOcrDeadline } from './ai-ocr-request.js'
export const GEMMA_MODEL = '@cf/google/gemma-4-26b-a4b-it'
export const GEMMA_TIMEOUT_MS = 100000
export const GEMMA_MAX_RESPONSE_BYTES = 64 * 1024
const BASE64_ALPHABET = new TextEncoder().encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')

export function gemmaImageBase64(bytes) {
  const input = new Uint8Array(bytes)
  if (typeof input.toBase64 === 'function') return input.toBase64()
  // Write ASCII bytes directly. Avoid millions of JS strings, spread argument
  // arrays, and intermediate binary strings for a single photo.
  const encoded = new Uint8Array(Math.ceil(input.length / 3) * 4)
  let i = 0, out = 0
  for (; i + 2 < input.length; i += 3) {
    const bits = (input[i] << 16) | (input[i + 1] << 8) | input[i + 2]
    encoded[out++] = BASE64_ALPHABET[bits >>> 18]
    encoded[out++] = BASE64_ALPHABET[(bits >>> 12) & 63]
    encoded[out++] = BASE64_ALPHABET[(bits >>> 6) & 63]
    encoded[out++] = BASE64_ALPHABET[bits & 63]
  }
  if (i < input.length) {
    const hasSecond = i + 1 < input.length
    const bits = (input[i] << 16) | (hasSecond ? input[i + 1] << 8 : 0)
    encoded[out++] = BASE64_ALPHABET[bits >>> 18]
    encoded[out++] = BASE64_ALPHABET[(bits >>> 12) & 63]
    encoded[out++] = hasSecond ? BASE64_ALPHABET[(bits >>> 6) & 63] : 61
    encoded[out] = 61
  }
  return new TextDecoder().decode(encoded)
}

export function gemmaFailure(error) {
  const detail = String(error?.message || '')
  const code = error?.code === 'timeout' ? 'timeout'
    : error?.code === 'response_too_large' ? 'empty_response'
    : /429|3040|capacity|rate.limit/i.test(detail) ? 'capacity'
    : /quota|credit|limit.exceeded/i.test(detail) ? 'quota'
    : /401|403|unauthoriz|permission/i.test(detail) ? 'permission'
    : /timeout|timed.out|deadline/i.test(detail) ? 'timeout'
    : /image|format|invalid|schema|input|400/i.test(detail) ? 'input'
    : /文字を読み取れません|empty|response/i.test(detail) ? 'empty_response' : 'unknown'
  const messages = {
    capacity: 'AIが混雑しています。時間をおいて再試行してください', quota: 'AIの利用枠を確認してください',
    permission: 'AIの利用権限を確認してください',
    timeout: 'AIの応答がタイムアウトしました。処理が続いている可能性があります。端末内OCRをご利用ください',
    input: 'AIが画像入力を受け付けませんでした', empty_response: 'AIの応答から文字を取得できませんでした',
    unknown: 'AI画像認識に失敗しました',
  }
  // Never return a provider message/name: it can contain receipt or prompt text.
  return { code, error: messages[code], automatic_retries: 0,
    ...(code === 'timeout' ? { inference_status: 'unknown' } : {}) }
}

export async function runGemmaInference(ai, inputs, mode, { timeoutMs = GEMMA_TIMEOUT_MS } = {}) {
  const timeoutError = new OcrBoundaryError('timeout', 504, 'Gemma inference deadline exceeded')
  return withOcrDeadline(async signal => {
    const result = await ai.run(GEMMA_MODEL, inputs, {
      signal, returnRawResponse: true,
      tags: ['app:kakeibo', 'feature:ocr', 'mode:' + mode, 'trigger:user'],
    })
    // Workers AI raw responses allow a byte limit before JSON parsing. Keep
    // object responses compatible with local/test bindings and older runtimes.
    if (result instanceof Response) {
      if (!result.ok) {
        void result.body?.cancel().catch(() => {})
        throw new Error('Workers AI HTTP ' + result.status)
      }
      let bytes
      try { bytes = await readBoundedOcrBytes(result, GEMMA_MAX_RESPONSE_BYTES, signal) }
      catch (error) {
        if (error?.code === 'body_too_large') throw new OcrBoundaryError('response_too_large', 502, 'Gemma response exceeds byte limit')
        throw error
      }
      let output
      try { output = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
      catch { throw new Error('Gemma response is not valid JSON') }
      return normalizeGemmaText(output)
    }
    return normalizeGemmaText(result)
  }, timeoutMs, timeoutError)
}

export function normalizeGemmaText(result) {
  const raw = typeof result === 'string' ? result : (result?.response || result?.description || result?.output_text || result?.choices?.[0]?.message?.content || '')
  const text = typeof raw === 'string' ? raw.slice(0, 16000).trim() : ''
  if (!text) throw new Error('画像から文字を読み取れませんでした')
  // Preserve lines so the existing Japanese receipt/statement parser can handle them.
  return text
}
export async function recognizeWithGemma(ai, bytes, mime, mode) {
  if (!ai?.run) throw new Error('AIの接続が設定されていません')
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) throw new Error('対応していない画像形式です')
  if (!bytes?.byteLength || bytes.byteLength > 4 * 1024 * 1024) throw new Error('画像は4MB以下にしてください')
  mode = ['receipt', 'statement', 'portfolio', 'portfolio-detail'].includes(mode) ? mode : 'statement'
  const imageUrl = 'data:' + mime + ';base64,' + gemmaImageBase64(bytes)
  const instruction = mode === 'portfolio-detail'
    ? [
      'これはSBI証券の投資信託「銘柄詳細」画面です。1銘柄の下にNISA（成長）とNISA（つみたて）が別々のカードで表示される場合があります。',
      '画面上の8桁の銘柄コードを読み、口座カードごとに保有数量と取得金額だけを読み取ってください。',
      '各口座につき1行を「銘柄コード|口座区分|保有口数|取得金額」の順番で出力してください。',
      '口座区分は成長投資枠ならgrowth、つみたて投資枠ならtsumitate。成長とつみたての両方があれば必ず2行を出してください。',
      '画面上の共通見出しに両口座名が並んでいても、それだけでは口座区分を判定せず、各カード左上のNISAラベルを使用してください。',
      '保有数量は口数、取得金額は円の整数です。4桁以上の数値に付くカンマを除いてください。',
      '評価額、基準価額、取得単価、前日比、売却注文中、評価損益は絶対に取得金額や口数として使用しないでください。',
      '保有数量・取得金額・口座区分のいずれかが読めないカードは行を補完せず、推測は禁止です。',
      '各カードを画像上から正確に転記してください。説明、見出し、コードフェンス、Markdownなどは一切不要です。'
    ].join('\n')
    : mode === 'portfolio'
    ? [
      'SBI証券の投資信託保有一覧の画像から、各銘柄の「現在の保有口数」と「累計取得金額」を正確に文字起こししてください。',
      '読める銘柄ごとに1行、形式は「銘柄名または8桁の銘柄コード|口座区分|保有口数|取得金額」としてください。',
      '口座区分は画像に明記されている場合のみ「成長」「つみたて」「合算」のいずれかを使い、それ以外は「不明」。',
      '保有口数は「口」単位の整数、取得金額は円単位の整数です。数字の桁区切りカンマは省略してください。',
      '評価額、評価損益、平均取得単価、基準価額、月額積立予定額を取得金額と混同しないでください。',
      '口数または取得金額が欠ける銘柄は出力しないでください。推定・計算・補完は禁止です。',
      '説明、ヘッダー、Markdown、余分な行は書かないでください。'
    ].join('\n')
    : mode === 'receipt'
    ? [
      '日本語レシートから購入取引を1件だけ、印字された内容に従って正確に読み取ってください。',
      '次の5項目を必ずこの順番で書いてください（各行1項目、説明不要）：',
      '店名: <正式な店名と支店名、読めなければ不明>',
      '日付: <購入日 YYYY-MM-DD、読めなければ不明>',
      '時刻: <購入時刻 HH:mm、印字がない・読めなければ不明>',
      '合計: <税込み購入合計額、読めなければ不明>',
      '支払方法: <印字された支払方法名、読めなければ不明>',
      '時刻はレジ付近の購入日時（例：レジ番号 2026/10/30(金) 12:36）から読み取ってください。',
      'スキャン時刻や現在時刻を補わず、営業時間・レジ番号・カード番号を取引時刻にしないでください。',
      'クーポン開始日・有効期限・引換期間・カード処理控えの日付は購入日として使わないでください。',
      '小計、税額、個別商品の金額、残高、釣銭、重複印字された決済金額は税込みの購入合計と混同しないでください。',
      '商品明細は上記5項目の後に改行で列挙してください。画像内の別の決済控えは新しい支出として扱わないでください。'
    ].join('\n')
    : [
      '日本語のカード・決済明細、Suica・PASMOなど交通系ICの利用履歴を読み取ってください。',
      '画像の1取引につき必ず1行、厳密に「日付,時刻,店舗名または駅名,金額,支払方法」の5列を半角カンマで出力してください。見出し・説明・Markdownは不要です。',
      '例：9月6日,不明,QP/ベルク,2264,不明',
      'カード明細は店舗名・金額・利用日・支払回数が複数行や複数列に分かれていることがあります。まず画像内の取引ごとのまとまり（行・カード・区切り線・余白）を把握し、各まとまりの中にある対応する項目をすべて読んでください。項目の位置や並び順は画面・銀行によって異なるため、固定位置を前提にしないでください。',
      '特に日付を見落とさないでください。「9月6日」「9/6」「2026/09/06」のような小さな文字や薄い灰色の文字も、同じ取引の範囲内で探してください。日付が店名や金額から離れていても同じ取引なら対応付け、隣の取引の日付を流用しないでください。同じ日付の取引が複数あっても結合しないでください。',
      '日付が画像に「9月6日」「9/6」のように年なしで表示されている場合は、その表記を維持し、年を推測しないでください。日付の年が印字されていればその年を含めてください。日付が本当に見当たらない・読めない場合だけ「不明」としてください。「今日」「昨日」「一昨日」と表示されている場合は、元の文字を日付列へそのまま書いてください。現在の日付や画像の撮影日を推測しないでください。',
      '日付に「2026/11/15(日)」「2026年11月15日（日）」のような曜日が付く場合は、日付列を「2026/11/15」のように年月日だけに正規化してください。曜日を取引時刻や支払方法に混ぜないでください。印字されていない時刻やカード名は推測せず「不明」のままにしてください。',
      '時刻がHH:mmで印字されていればそのまま出力し、「3時間前」「40分前」「今」など相対表示しかなければその文字を時刻列に残してください。日付と時刻は別の項目です。日付だけ印字され時刻の記載がない場合、時刻だけ「不明」にしてください。日付・時刻への変換はアプリで行うためモデルは換算しないでください。',
      '「1回払い」「分割払い」「リボ払い」などは支払回数・支払区分であり、支払方法のカード名ではありません。これらだけが記載されている場合、支払方法は「不明」にしてください。',
      '駅名の末尾の「駅」は削らず保持してください。「駅店」「駅前店」など店舗名の一部であればそのまま残してください。',
      '「〇〇駅から - 交通機関」などの補助説明は店舗名や金額に混ぜず、取引先となる駅名だけを転記してください。',
      '金額はそれぞれの取引に対応する円の整数を半角数字のみ（例：3808）で出力してください。¥・円・桁区切りカンマは金額列に含めず、残高・別の行の金額・日付の年を金額にしないでください。',
      '店舗名列には店名だけを書き、同じ行に表示された金額、日付、時刻、支払い状況、カード名を混ぜないでください。支払い通知画面では右側の金額とその下の取引日時を同一取引に対応させてください。',
      'PayPayのロゴや明確なPayPayクレジット表記と「クレジット VISA」が同じ取引の支払方法として確認できる場合は「PayPayクレジット」と書いてください。VISAだけでは発行カードを特定できないため、PayPayの根拠がなければ「VISA」など見えた文字のみを記載してください。',
      '支払方法は画面で明示された場合のみ出力してください。Suicaの利用履歴のように見えても画面に記載がない場合は「不明」。',
      '複数取引は省略も結合もせず、読み取れない値は「不明」としてください。'
    ].join('\n')
  return runGemmaInference(ai, {
    messages: [{ role: 'user', content: [
      { type: 'text', text: instruction + ' 読めない箇所は推測せず「不明」と書いてください。説明やMarkdownを追加しないでください。' },
      { type: 'image_url', image_url: { url: imageUrl } }
    ] }],
    max_completion_tokens: 2048,
    chat_template_kwargs: { enable_thinking: false },
    temperature: 0
  }, mode)
}
