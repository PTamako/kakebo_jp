# Gemma OCR 运行边界整改（2026-12-02）

## 实证问题与变更

家計簿的 `functions/api/gemma-ocr.js` 使用 `@cf/google/gemma-4-26b-a4b-it`，由原始主人页面和家庭成员页面的 OCR 路由调用。知学源码使用 Llama / M2M100；不能仅凭账户级 AI 数据把所有模型归到文书助手。

- 两个 OCR 路由原先只检查 `Content-Length` 后就调用 `formData()`。现在在解析 multipart 前按实际流量累计，最多读取 5 MiB，超限立即取消；没有长度头的请求同样受限。上传完成期限为 60 秒，4 MiB 单张图片限制不变，空图片在预留次数前拒绝。
- 图片原先通过 `Array.from` 生成每字节一个 JavaScript 字符串的数组。现在优先使用运行时原生 `Uint8Array.toBase64`，否则在固定大小的 Uint8Array 内写入 Base64 ASCII 字节，避免逐字节字符串、spread 参数数组和中间二进制字符串。字节与 Base64 结果保持完全一致。
- Workers AI 调用使用 `returnRawResponse`，在 JSON 解析前将真实响应限制为 64 KiB。100 秒期限覆盖请求和完整响应体；传递 AbortSignal，同时保留 Promise deadline，兼容不响应取消的绑定。
- 超时后的推理是否已停止、是否继续计量尚不能从取消信号得知。响应明确标记 `inference_status: unknown`、`automatic_retries: 0`，保留原来的每日次数预留；没有自动重试、补跑或退回次数。
- 原始提供方错误可能包含输入或票据文字。两条路由的错误诊断只保留受控类别、模型、服务器生成的 request ID、耗时和零自动重试次数。成功响应也带 request ID / 耗时，未新增成功日志，未启用或修改日志配置。
- AI options 增加固定非敏感标签 `app:kakeibo`、`feature:ocr`、`mode:<已验证模式>`、`trigger:user`，便于后续按应用区分新调用。不能据此补全历史人工重试量。

模型、图像分辨率、提示词、2048 输出 Token 配置、thinking 关闭、temperature 0 和既有 JST 每日共享 20 次上限均保留。前端失败后使用端末内 OCR，不会二次调用云端模型。无新增表、R2、Gateway 或收费资源；不修改 Cron、付费方案或用户保存的数据。

## 验证

`scripts/gemma-boundaries.test.js` 覆盖真实 multipart 无长度头、超限与停滞流取消、4 MiB Base64 保真、原始 AI 响应字节限制、请求和响应体期限、取消后无重试、失败不退配额、日志不泄露模拟票据内容。

连同已有 Gemma / Suica / 明细日期 / PayPay / 共享配额回归共 45 项通过，无真实 AI 推理调用。最终发布仍需统一执行现有 `npm run verify:release`、Pages/Worker dry-run 与受控部署检查。

## 平台依据

- Workers AI binding：https://developers.cloudflare.com/workers-ai/configuration/bindings/
- Cloudflare 官方运行时 `AiOptions.signal`、`returnRawResponse` 与原始响应行为：https://github.com/cloudflare/workerd/blob/main/src/cloudflare/internal/ai-api.ts
- 本次核查的已安装 Workers 类型同样定义 `signal`、`returnRawResponse`、每次最多 5 个静态 tags。没有新增 Gateway 路由或改变计费来源。

100 秒是应用的等待边界，不是 Cloudflare 收费取消保证；尚无证据可声称历史重复推理已归零。
