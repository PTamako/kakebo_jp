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
Vue 3 / Vite / Cloudflare Pages / D1 / R2 / Cloudflare AI（任意）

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
再利用条件は未確定です。LICENSE ファイルが追加されるまでは、MIT 等のオープンソースライセンスが適用されると解釈しないでください。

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
Vue 3, Vite, Cloudflare Pages, D1, R2, and optional Cloudflare AI.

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
Reuse terms have not yet been selected. Do not assume an MIT or other open-source license applies until a LICENSE file is added.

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
Vue 3、Vite、Cloudflare Pages、D1、R2，以及可选的 Cloudflare AI。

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
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

This software is released under the MIT License. See LICENSE for details. Third-party assets and datasets may be subject to separate terms.

本项目采用 MIT License，详情请查看仓库中的 LICENSE 文件。第三方素材和数据可能适用独立的授权条件。
