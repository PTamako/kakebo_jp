# 家計簿 — Personal Finance PWA

<p align="center">
  <strong>日々の支出から、カード・電子マネー・資産の動きまで。</strong><br>
  <em>A privacy-conscious personal finance tracker for everyday life in Japan.</em>
</p>

<p align="center">
  <a href="#日本語">日本語</a> · <a href="#english">English</a> · <a href="#简体中文">简体中文</a>
</p>

---

## 日本語

Vue 3 と Cloudflare を利用した、日本の生活に合わせた家計簿 PWA です。日々の明細だけでなく、クレジットカード、プリペイド残高、チャージ・振替、固定費、投資信託の保有情報をまとめて管理できます。

### 主な機能
- 手入力、テキスト解析、レシート・利用明細画像の OCR
- 月次・年次集計、カテゴリ別統計、カレンダー表示
- クレジットカード、プリペイドカード、電子マネー残高の管理
- チャージ、利用、振替、固定費の記録
- SBI 投資信託の保有情報・積立予定の記録
- JSON バックアップと復元、レシート画像の ZIP 保管
- 端末内 OCR と、ユーザーが明示的に有効化した外部 AI OCR

### 技術スタック
- **フロントエンド：** Vue 3、JavaScript、Vite、`vite-plugin-pwa`。PWA の manifest / service worker をビルドします。
- **フロントエンド配信：Cloudflare Pages。** Vite の `dist/` を Pages がホストします。このプロジェクトの通常のフロントエンド配信は Workers Static Assets ではありません。
- **バックエンド API：Cloudflare Pages Functions。** `functions/api/` の API ハンドラーが Pages のサーバー側ランタイムで実行されます。
- **追加 Worker：** HomeFlow / 文書助手とのプライベート Service Binding 用ブリッジ Worker、および基準価額などの定期同期用 Cron Worker を別々に運用します。
- **データ：** Cloudflare D1（家計簿データ）とプライベート R2（レシート画像）。
- **AI 実行基盤：** Cloudflare Workers AI binding（画像 OCR は下記のモデル欄を参照）。
- **端末内処理：** Tesseract.js 7 によるブラウザー内 OCR。

### AI モデル・OCR エンジン
- **Cloudflare Workers AI：** `@cf/google/gemma-4-26b-a4b-it`。ユーザーが明示的に実行したレシート・カード明細などの画像 OCR に使用します。
- **端末内 OCR：** Tesseract.js 7。端末内での文字認識用で、Gemma とは別の処理経路です。
- Gemma のクラウド推論は任意機能です。画像を送信する前のユーザー操作・確認、回数制限、タイムアウト時の自動再試行なしを前提とします。

### 外部サービス・アプリ連携
- **HomeFlow SSO：** OAuth 2.0 Authorization Code + PKCE（S256）で中央 HomeFlow のユーザー ID・家庭 ID・role を検証します。Service Binding によるサーバー間通信を使用します。
- **家計簿の金融データは独立管理：** SSO の本人確認だけで既存の帳簿・資産 API への権限が付与されるわけではありません。現在の SSO 完了応答も `ledger_access: false` を明示しており、金融 API のアクセス制御は別途必要です。
- 銀行・証券会社のログイン情報を取得する汎用プラグインや自動口座接続機能ではありません。

### 開発・テスト
必要環境: Node.js 24.22.3 以上 25 未満

```bash
npm ci
npm run test:parse
npm run verify:release
npm run dev
```

### セルフホストについて
現在の Wrangler 設定には作者の本番 D1 ID、R2、HomeFlow 連携などが記載されています。**設定を変更せずにデプロイしないでください。** 自分の Cloudflare アカウントで Pages、D1、プライベート R2 を用意し、すべての ID・バケット名・Service Binding・環境変数を自分用に変更してください。HomeFlow 連携を使わない場合は関連バインディングと SSO 機能を無効化してください。既存 D1 に schema.sql を再実行したり、初期化したりしないでください。

### データ保護
- 実際の家計データ、カード番号、口座情報、OCR 原本をテストデータとして公開しないでください。
- 認証情報と Cloudflare Secret は環境変数・Secret 管理機能に保存してください。
- バックアップの復元は、必ず独立したテスト用 D1 で検証してください。
- SBI の記録は家計簿上の管理情報であり、証券会社での約定や入金を保証するものではありません。
- 金融機関の認証情報をアプリや公開リポジトリに保存しないでください。

### ライセンス
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

---

## English

A Japan-focused personal finance PWA built with Vue 3 and Cloudflare. It helps track everyday transactions as well as cards, prepaid balances, transfers, recurring expenses, and investment-fund records.

### Backup and restore
New JSON backups use **v4** and include SHA-256 integrity metadata. Older v1–v3 backups remain readable. Receipt images are stored in private R2 and can be archived together with ledger data in a ZIP. Restore does not silently overwrite existing records; review the import before proceeding.

### Features
- Manual entry, text parsing, and OCR for receipts and statements
- Monthly/yearly reports, category summaries, and calendar views
- Credit cards, prepaid cards, and e-money balance tracking
- Top-ups, spending, transfers, and recurring expenses
- SBI investment-fund holdings and contribution-plan records
- JSON backup and restore, plus ZIP archive support for receipt images
- On-device OCR and optional external AI OCR with explicit user activation

### Tech stack
- **Frontend:** Vue 3, JavaScript, Vite, and `vite-plugin-pwa` for the PWA manifest and service-worker build.
- **Frontend hosting — Cloudflare Pages:** hosts the Vite `dist/` output. The main frontend hosting path in this project is Cloudflare Pages, **not Workers Static Assets**.
- **Backend APIs — Cloudflare Pages Functions:** API handlers under `functions/api/` run in the Pages server-side runtime.
- **Additional Workers:** a private Service-Binding bridge for HomeFlow/document-assistant integration, plus a separate Cron Worker for scheduled NAV and related synchronization.
- **Data:** Cloudflare D1 for bookkeeping data and private R2 for receipt images.
- **AI runtime:** Cloudflare Workers AI binding; see the model section below for the specific model.
- **On-device processing:** Tesseract.js 7 for browser-side OCR.

### AI models and OCR engines
- **Cloudflare Workers AI:** `@cf/google/gemma-4-26b-a4b-it` for user-initiated receipt, card-statement, and related image OCR.
- **On-device OCR:** Tesseract.js 7, running separately on the user's device.
- Cloud inference is optional and requires an explicit user action/confirmation. The implementation applies usage limits and does not automatically retry ambiguous timeouts.

### External services and app integrations
- **HomeFlow SSO:** OAuth 2.0 Authorization Code + PKCE (S256) verifies the central HomeFlow user ID, household ID, and role through a server-side Service Binding.
- **Identity is not ledger authorization:** SSO alone does not grant access to existing ledger or asset APIs. The current SSO completion response explicitly returns `ledger_access: false`; financial API authorization remains a separate control.
- This is not a generic bank/broker plug-in or an automatic connection to financial institution accounts.

### Development and tests
Requirements: Node.js >=24.22.3 and <25.

```bash
npm ci
npm run test:parse
npm run verify:release
npm run dev
```

### Self-hosting
The current Wrangler configuration contains the author's production D1 identifier, R2 bucket, and HomeFlow integration. **Do not deploy without replacing these settings.** Provision your own Cloudflare Pages project, D1 database, and private R2 bucket. Replace all IDs, bucket names, service bindings, and environment variables. If you do not use HomeFlow, disable its bindings and SSO integration. Never run schema initialization against an existing database.

### Data protection
- Never publish real household transactions, card/account details, or original OCR documents as test data.
- Store credentials in environment variables and Cloudflare Secrets.
- Test backup restoration only against an isolated test database.
- SBI entries are bookkeeping records and do not confirm brokerage execution or settlement.
- Never store financial institution credentials in the app or public repository.

### License
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

---

## 简体中文

这是一款面向日本生活场景的个人记账 PWA，使用 Vue 3 和 Cloudflare 构建。不仅能管理日常收支，还能管理信用卡、预付卡、电子钱包余额、充值、转账、固定支出和基金持仓记录。

### バックアップ・復元
新規 JSON バックアップは **v4** 形式で SHA-256 整合性情報を含みます。旧形式 v1〜v3 の読み込みにも対応します。レシート画像は非公開 R2 に保存し、帳簿データと画像をまとめて ZIP で保管できます。復元は既存データを無断で上書きせず、内容を確認してから実行してください。

### 备份与恢复
新建 JSON 备份采用 **v4** 格式，包含 SHA-256 完整性信息，并兼容读取 v1～v3。收据图片保存在私有 R2 中，可以将账本和图片一起打包为 ZIP。恢复时不会擅自覆盖现有数据，请先核对内容再执行。

### 主要功能
- 手动记账、文本解析、收据和账单图片 OCR
- 月度/年度统计、分类汇总和日历
- 信用卡、预付卡、电子钱包余额管理
- 充值、消费、转账和固定支出记录
- SBI 基金持仓与定投计划记录
- JSON 备份与恢复、收据图片 ZIP 归档
- 本机 OCR，以及用户明确启用后才使用的外部 AI OCR

### 技术栈
- **前端：** Vue 3、JavaScript、Vite，以及用于构建 PWA manifest / service worker 的 `vite-plugin-pwa`。
- **前端托管：Cloudflare Pages。** 托管 Vite 生成的 `dist/`。本项目主要使用 Cloudflare Pages 提供前端页面，**不是 Workers Static Assets**。
- **后端 API：Cloudflare Pages Functions。** `functions/api/` 下的 API 处理器运行在 Pages 服务端运行环境中。
- **额外 Workers：** 用于连接 HomeFlow / 文书助手的私有 Service Binding 桥接 Worker，以及负责净值等定时同步的独立 Cron Worker。
- **数据存储：** Cloudflare D1（家计簿数据）和私有 R2（收据图片）。
- **AI 运行环境：** Cloudflare Workers AI binding；具体模型见下方模型章节。
- **设备本地处理：** Tesseract.js 7，在浏览器内执行 OCR。

### AI 模型与 OCR 引擎
- **Cloudflare Workers AI：** `@cf/google/gemma-4-26b-a4b-it`，用于用户主动发起的收据、信用卡账单等图片 OCR。
- **设备本地 OCR：** Tesseract.js 7，在用户设备上独立运行。
- 云端推理属于可选功能，需要用户主动操作并确认；系统设有调用次数限制，结果不明确的超时不会自动重试。

### 外部服务与应用联动
- **HomeFlow 单点登录：** 使用 OAuth 2.0 Authorization Code + PKCE（S256），通过服务端 Service Binding 验证 HomeFlow 的用户 ID、家庭 ID 和角色。
- **身份验证不等于账本授权：** 仅完成 SSO 并不会自动获得现有账本或资产 API 的访问权限。目前 SSO 完成响应明确返回 `ledger_access: false`，财务 API 仍有独立的权限控制。
- 这不是通用银行/证券账户插件，也不会自动连接金融机构账户。

### 开发与测试
需要 Node.js >=24.22.3 且 <25。

```bash
npm ci
npm run test:parse
npm run verify:release
npm run dev
```

### 独立部署
当前 Wrangler 配置包含作者生产 D1 的 ID、R2 Bucket 和 HomeFlow 内部联动。**不能不修改配置就直接部署。** 请使用自己的 Cloudflare 账号创建 Pages、D1 和私有 R2，替换所有数据库 ID、Bucket 名称、Service Binding 和环境变量。不使用 HomeFlow 的话，必须关闭对应绑定和 SSO。不要对已有数据库重新执行 schema 初始化。

### 数据保护
- 不要把真实家庭账目、卡号、账户信息或 OCR 原件作为测试数据公开。
- 凭证应保存在环境变量和 Cloudflare Secrets 中。
- 备份恢复只能在隔离的测试数据库中验证。
- SBI 记录只是记账信息，不代表证券账户已经成交或到账。
- 不要在应用或公开仓库中保存金融机构登录凭证。

### 许可证
本项目采用 MIT License，详情请查看仓库中的 LICENSE 文件。第三方素材和数据可能适用独立的授权条件。
undefined

## 四つのアプリの構成と連携

家計簿は取引・カード・残高・資産記録を独立管理します。HomeFlow SSO は本人確認に限られ、帳簿 API の利用権限は別途判定します。

```mermaid
flowchart TD
  HF["HomeFlow<br/>中央 ID・家庭・タスク"]
  KB["家計簿<br/>取引・カード・資産"]
  DA["日本生活文書アシスタント<br/>文書・OCR・翻訳・Google"]
  ZX["知学<br/>学習・問題集・語彙"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|許可された読み取り専用データ| HF
  DA -->|署名付き API / 対応機能のみ| HF
  DA -->|単語・例文同期 / 対応機能のみ| ZX
```

### データとセキュリティの境界
- 各アプリは独立した Worker / D1 / R2 と業務データを持ち、データベースを直接共有しません。連携は認証済み API、Cloudflare Service Binding、署名付きリクエストなど、個別に設定された経路を使用します。
- SSO は OAuth 2.0 Authorization Code + PKCE（S256）による独自の本人確認連携です。汎用 OIDC（ID Token / JWKS）ではありません。Google OAuth は別の認可フローです。
- SSO でログインできても、帳簿・文書・学習データへのアクセス権が自動付与されるわけではありません。各アプリが自分のセッション、ロール、データ権限を検証します。
- 家計簿の SSO 応答は `ledger_access: false` を明示します。HomeFlow での表示連携は読み取り専用で、家計簿の書き込み権限とは別です。
- 連携機能には対応する Service Binding、client 登録、環境変数 / Secret、機能フラグが必要です。コードが存在するだけで、任意のセルフホスト環境ですぐに連携するわけではありません。
- 各アプリを単独でセルフホストする場合、不要な連携を無効化し、自分の Cloudflare リソースと Secret を設定してください。

## Architecture and integration across the four apps

Kakeibo independently manages transactions, cards, balances, and asset records. HomeFlow SSO verifies identity only; ledger API authorization is evaluated separately.

```mermaid
flowchart TD
  HF["HomeFlow<br/>Identity / household / tasks"]
  KB["Kakeibo<br/>Transactions / cards / assets"]
  DA["JP Document Assistant<br/>Documents / OCR / translation / Google"]
  ZX["Zhixue<br/>Study / questions / vocabulary"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|Permitted read-only data| HF
  DA -->|Signed API / when enabled| HF
  DA -->|Vocabulary and examples / when enabled| ZX
```

### Data and security boundaries
- Each app owns its Worker, D1/R2 storage, and business data. They do not share databases directly. Integrations use separately configured authenticated APIs, Cloudflare Service Bindings, or signed requests.
- SSO is a custom identity flow based on OAuth 2.0 Authorization Code + PKCE (S256), not a general-purpose OIDC provider (no ID Token or JWKS). Google OAuth is a separate authorization flow.
- Signing in does not automatically grant access to ledger, document, or study data. Each app validates its own session, role, and data permissions.
- Kakeibo's SSO response explicitly sets `ledger_access: false`. HomeFlow's bookkeeping view is read-only and does not grant write access to Kakeibo.
- Integrations require the relevant Service Bindings, registered clients, environment variables/secrets, and feature flags. The presence of code alone does not make integrations active in an arbitrary self-hosted deployment.
- Disable unused integrations and configure your own Cloudflare resources and secrets when self-hosting an app independently.

## 四个平台的架构与联动

家计簿独立管理交易、卡片、余额和资产记录。HomeFlow SSO 只负责身份验证，账本 API 权限仍需单独判断。

```mermaid
flowchart TD
  HF["HomeFlow<br/>统一身份 / 家庭 / 任务"]
  KB["家计簿<br/>交易 / 卡片 / 资产"]
  DA["日本生活文书助手<br/>文书 / OCR / 翻译 / Google"]
  ZX["知学<br/>学习 / 题库 / 词汇"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|获准的只读数据| HF
  DA -->|签名 API / 启用后| HF
  DA -->|单词和例句同步 / 启用后| ZX
```

### 数据与安全边界
- 每个平台拥有独立的 Worker、D1/R2 和业务数据，不直接共用数据库。平台间通过单独配置的认证 API、Cloudflare Service Binding 或签名请求通信。
- SSO 使用 OAuth 2.0 Authorization Code + PKCE（S256）实现定制身份验证，并非通用 OIDC（不提供 ID Token / JWKS）。Google OAuth 是另一套独立授权流程。
- SSO 登录成功不代表自动获得账本、文书或学习数据权限；每个平台仍需验证自己的会话、角色和数据访问权限。
- 家计簿的 SSO 响应明确返回 `ledger_access: false`。HomeFlow 中的家计簿数据联动是只读的，不会授予家计簿写入权限。
- 联动需要正确配置 Service Binding、客户端登记、环境变量 / Secret 和功能开关。代码中存在接口，不代表任意自部署环境已自动启用。
- 单独自部署某个平台时，应关闭不需要的联动，并替换为自己的 Cloudflare 资源和 Secret。
