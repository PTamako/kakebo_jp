# 家庭财务数据库灾难恢复

本手册对应 `scripts/disaster-recovery.mjs`，格式 `kakeibo-household-disaster-recovery` **version 1**。这是管理员使用的离线加密备份与隔离恢复工具。应用中的 v4 JSON / ZIP 继续用于便携账簿、部分设置和其允许读取的小票，**不是家庭数据库全备份**。这里不增加浏览器恢复 API，也不把其他家庭成员的私人账户开放给普通 owner 页面。

## 能恢复什么

管理员包由一个加密目录组成。`header.json` 只含格式、固定密码派生参数、随机盐和包 ID；清单、SQL、R2 内容分别经过 AES-256-GCM 认证加密。对象名、表名、成员信息、摘要、来源数据库 ID 和源 R2 元数据都在加密清单内。文件名采用编号，不含用户姓名、交易详情或 R2 key。需要复制**整个目录**；不能只保存清单或几个 SQL 文件。

| 范围 | 保留与验证 |
|---|---|
| 每一个已配置 D1 | 全量 SQL；全部应用表、隐式/显式索引、触发器、视图、`sqlite_sequence`；每表列清单、行数及内容摘要；`schema_migrations` / `d1_migrations`、`user_version` / `application_id`（如导出中包含） |
| 家庭金融历史 | 账户原始 ID 和归属、审批准备/执行/撤销记录、余额/积分/卡账/银行/SBI 日记、关联表、审计事件、草稿和应用状态、会话等数据库内容。不会筛掉取消后的零金额占位行，也不会重新生成历史交易 ID |
| HomeFlow 配对 | 家计簿身份链接必须对应 HomeFlow 用户及家庭成员角色；家计簿中的 HomeFlow 审批 ID 必须对应同一家庭、请求人、摘要及资源，或对应既有个人积分的本地不可变证明表 |
| R2 | 全桶 key 清单、所有对象字节、SHA-256、size、ETag、HTTP/custom metadata、storage class；包括尚未关联、准备中和仍残留的对象 |
| 小票关联 | 旧小票与明细/回收箱、成员小票与原请求及归属、共享小票/copy 记录与内容对应；已 ready 的引用必须存在且摘要/大小匹配 |
| 删除状态 | 原样保留 D1 tombstone、共享 purge 状态。即使桶内仍残留对应字节，也不把删除状态改回可见 |
| 第三个及更多数据库 | 可配置结构化跨库字段配对规则；未纳入的依赖必须明确记录为 `separate-required`，验证摘要会报告数量 |

`capture` 用来源 `sqlite_schema` 与导出恢复结果逐项比较；Cloudflare 保留且不可查询的 `_cf_KV` 内部表除外。新增的普通表会自动纳入，不依赖手写的财务表 allowlist。当前回归演练使用仓库现行核心 schema 加全部 0022 以后的家庭财务迁移，包含 **125 张表、323 个索引、342 个触发器**，另加未来表/触发器证明覆盖不会冻结在这个数量。

对 `scope: "household-finance"`，必须同时包含一个 `kakeibo` profile 数据库和一个 `homeflow` profile 数据库。只备份家计簿时可使用 `component`，但含家庭身份的家计簿仍必须提供 HomeFlow 配对，不能宣称已获得双项目完整恢复。HomeFlow 的媒体若有记录，也必须纳入对应完整桶。检测到 document / study 等跨应用审批或家计簿 document 财务证据时，必须声明其依赖；若声明已纳入，必须配置实际跨库字段匹配。

## 明确的边界

数据库和对象恢复与系统重新上线是两件事。包不包含 Worker/Pages 源代码、Cloudflare account 配置、DNS、Service Binding、OAuth 客户端配置、密钥值、外部银行状态或第三方服务的数据。密钥只记录**变量名需求**，值由现有密码管理/secret 管理独立保存。特别是 `KAKEIBO_FAMILY_PENDING_KEY` 和 `KAKEIBO_SSO_ENCRYPTION_KEY`：如果丢失旧密钥，保存着密文的历史准备项/会话不能凭 SQL 自动解密。

未纳入的外部应用显示为 `configured-resources-with-external-dependencies`，不得描述为“四库全系统已恢复”。配置里的声明与配对规则应由管理员依据当前服务绑定和 schema 维护。程序能检查已配置的关系和已知应用依赖，不能证明未知未来服务的所有业务约束。

没有跨 D1、跨 R2 的共同事务。正式采集前，管理员须安排**覆盖所有应用写入、审批执行、后台任务、图片上传/删除的协调停写窗口**。`capture` 不自动修改任何开关；`writeFreeze.confirmed` 是操作者对窗口已实际生效的声明。采集会前后各导出一次完整 D1，比较逻辑 schema 和全部表内容摘要，并前后遍历 R2 全桶清单。任何漂移会拒绝成包。这些检查可发现采集期间的变化，但不能替代停写，也不能证明两个检查之间没有发生又撤回的写入。

Cloudflare 官方说明正在运行的 D1 export 会阻塞该数据库的其他请求。`capture` 会执行两次导出，应由管理员安排维护窗口；普通部署/构建不会运行它。REST token 只需读取对应既有 D1/R2 的权限；工具不创建资源、不调用 D1 import、不执行远端写入 SQL、不 PUT/DELETE R2。

## 运行环境和文件保护

需要 **Node.js >=24.22.3 且 <25**，仓库构建固定为已验证的 Node.js 24.22.3。其他主版本未纳入此工具的支持承诺。不需要 Python、sqlite3 CLI、Wrangler 登录或新增 npm 包。`pack`、`verify`、`restore-local` 均离线运行；`capture` 额外需要 Cloudflare API 网络访问与管理员只读 token。

在可信、全盘加密的工作机上操作。设置专用 `TMPDIR` 到加密盘，因为 SQL 核验必须短暂生成明文临时文件。程序为临时/输出目录设置 0700、文件设置 0600，并在成功/失败后清理临时目录；进程被 SIGKILL、断电或系统崩溃时可能遗留 `.kakeibo-dr-incomplete-*` / `kakeibo-dr-*` 目录。恢复演练输出也是**敏感明文**，不应公开或加入 Git。操作系统删除文件不等于安全擦除，所以加密盘是必要的存储边界。

密码文件必须是普通文件，权限 0600（Windows 需由账户 ACL 保护），内容为 16～1024 个字符的高熵密码。密码不放进命令参数、配置 JSON、日志或 Git；只设置密码文件的路径。`capture` 的 API token 经密码管理器注入 `CLOUDFLARE_API_TOKEN`，不得保存进配置。程序输出只含计数、布尔值和错误代码，不输出 SQL、对象名、账户名或 token。

```bash
node --version
export TMPDIR=/private/encrypted-work/tmp
export KAKEIBO_DR_PASSWORD_FILE=/private/encrypted-work/recovery-password.txt
node scripts/disaster-recovery.mjs --help
```

配置模板见 [`disaster-recovery-config.example.json`](disaster-recovery-config.example.json)。复制到私有工作目录，填写真实 account ID、每个数据库 ID、R2 桶名、停写窗口和依赖。模板中的 `confirmed: false` 是有意的：未落实停写不能开始采集。不要提交填写后的配置或捕获的数据。

## 1. 读取既有 Cloudflare 资源并成包

确认全部相关写入已经停止并完成在途任务；此后将私有配置的 `writeFreeze.confirmed` 设为 true，并写实际窗口 ID 和开始时刻。让密码管理器将只读 token 注入当前进程环境后执行：

```bash
node scripts/disaster-recovery.mjs capture \
  --config /private/encrypted-work/capture.json \
  --out /private/encrypted-work/family-backup-2026-12-02
```

输出目录必须不存在。流程为完整 D1 导出、R2 分页完整遍历/内容读取、第二次 D1 全量导出及全桶清单比对、本地完整重建与关系核验、加密、再解密验证一遍，最后将未发布的临时目录原子重命名为输出目录。失败不会创建可使用的完成包。连续导出或分页失败不允许以“部分成功”降级。

R2 GET 必须与 listing 的 ETag/size 一致。HTTP metadata/custom metadata 也属于前后清单比较内容。现有图片没有 content-encoding；遇到带 content-encoding 的对象、SSE-C、无法安全表示的远端 dot-segment key、虚拟表等不支持情况会明确失败，不省略对象、不删除虚表。可由管理员使用可靠的原始字节导出后进入下一节离线 `pack`，但仍须完整核验来源。

成功后，建议将完整加密目录复制到既有的两处受保护存储，并从其中一份重新运行 `verify`。密码与加密包分开保管。程序没有创建定时任务、保留策略或新存储服务；一次演练也不代表已存在持续备份。

## 2. 已有全量导出文件的离线封包

`pack` 接受管理员已准备的 SQL 与对象清单；它验证这些材料的可恢复性、内部完整性及配对关系，**无法自行证明提供者没有在导出前删除表/行，或是否真的枚举了整个远端桶**。因此清单必须来自可信全量导出，`inventoryComplete: true` 是管理员对完整枚举的声明。清单会标记 `operator-supplied-exports`，与实际 API `capture` 的来源证据不同。

在配置中的每个数据库增加相对路径 `sqlFile`；每个桶增加 `inventoryComplete: true` 和 `objects`：

```json
{
  "name": "receipts",
  "sourceName": "kakeibo-receipts",
  "inventoryComplete": true,
  "objects": [
    {
      "key": "receipts/v1/123",
      "file": "objects/000001.bin",
      "size": 12345,
      "sha256": "<64 lowercase hex digits calculated from the original bytes>",
      "etag": "<original R2 etag>",
      "httpMetadata": { "contentType": "image/jpeg" },
      "customMetadata": {}
    }
  ]
}
```

相对路径必须位于配置文件所在目录内部；不允许 `..`、绝对路径或符号链接。`key` 只作 R2 对象标识，不用作本地路径。执行：

```bash
node scripts/disaster-recovery.mjs pack \
  --config /private/encrypted-work/offline-pack.json \
  --out /private/encrypted-work/family-backup-offline
```

## 3. 验证与隔离恢复

```bash
node scripts/disaster-recovery.mjs verify \
  --bundle /private/encrypted-work/family-backup-2026-12-02

node scripts/disaster-recovery.mjs restore-local \
  --bundle /private/encrypted-work/family-backup-2026-12-02 \
  --out /private/encrypted-work/rehearsal-2026-12-02
```

恢复只接受不存在的新目标目录。先认证全部密文并核对字节摘要，再在新 SQLite 文件执行 SQL，验证 `integrity_check`、`foreign_key_check`、全部 schema/table 内容、HomeFlow/其他数据库配对和小票对象。成功产物包含 `<database-name>.sql`、`<database-name>.sqlite`、编号对象文件、`r2-objects.json` 元数据映射、解密清单及 `LOCAL_VERIFIED.json`。实际 SQL 不会调用任何线上端点。

`LOCAL_VERIFIED.json` 只有在全部完成后才出现，状态为 `LOCAL_ISOLATED_RESTORE_VERIFIED`，并明确 `productionCutoverAuthorized: false`。它不是上线批准，也不是 Cloudflare 导入完成证明。任何错误、认证失败、缺失对象、跨库错配或执行超时都不会发布输出目录；已存在的目标不被覆盖。

恢复 SQL 在独立 Node 子进程内执行，扩展加载关闭；SQLite authorizer 禁止 `ATTACH` / `DETACH`、虚拟表、临时表/触发器、危险 PRAGMA，以及 `load_extension`、`readfile`、`writefile`、`eval`。不执行包内脚本，不使用 shell，不把对象 key 拼成本地文件名。子进程不继承 API token、密码文件环境或 NODE_OPTIONS；实际进入 db.exec 的 authorizer 后开始 60 秒超时，超时使用 SIGKILL 并等待进程退出再清理。另设 512 MiB JavaScript heap、256 MiB SQLite native heap、每库 256 MiB 文件上限和 SQLite limit；不支持的 SQL 会失败。大小上限为单 SQL 128 MiB、单对象 32 MiB、全部明文 2 GiB、清单 32 MiB、对象数 100,000；触及上限应审查并扩展实现，不能静默截断。

## 4. 将来确需正式恢复时

本版本**故意没有远端 restore 子命令**。正式事故处置须以已验证的加密包为输入，安排停写和回滚，由管理员另行批准切换：

1. 先保全当前线上时点及不可变备份，不覆盖原数据库/原桶。确认来源环境、目标环境、全部相关应用和密钥可用。
2. 只向新建且隔离的目标数据库/桶导入。SQL/对象顺序不构成跨资源事务；中间失败的目标不得绑定到公开应用。保留原 key、原 ID、元数据与 tombstone，不调用业务 API 重新记账或重放审批。
3. 在目标重新执行逐表/逐对象摘要及跨库配对验证，再以隔离网络/测试身份检查用户隔离、余额、审批幂等性、小票可读性和已删除对象不可见性。
4. 会话/令牌表为了精确恢复而保留，不能直接把旧会话当作重新上线后的授权依据。切换前依据现有认证方案轮换或撤销旧凭据，恢复服务绑定/OAuth 配置，并保存配置回滚计划；不要遗失用于历史财务密文的旧解密密钥。
5. 只有整组数据、对象、依赖与密钥都验证通过才能切换。失败保留原服务/回滚目标，不能将部分成功的 D1 或 R2 单独发布。

## 配对规则

跨应用数据库可以使用如下结构化规则；只允许字段对比，不接受用户提供的自由 SQL。列的顺序就是复合键顺序，NULL 引用忽略，非 NULL 引用必须有对应目标。包含一个应用而没有关系配对规则不能证明它与本包同属同一时点。

```json
{
  "name": "document-owner-membership",
  "from": { "database": "jp-document-assistant", "table": "<actual source table>", "columns": ["household_id", "owner_user_id"] },
  "to": { "database": "homeflow", "table": "household_members", "columns": ["household_id", "user_id"] }
}
```

字段名应以当前实际 schema 为准，不把示例占位字符串直接用于生产。财务证据还应按原 `source_document_id` / `source_candidate_id` / payload hash 对原应用证据表配置规则；配对不能只比较行数。

## 维护与官方参考

新回归测试自动包含在 `npm run test:parse` / 发布构建：

```bash
node --test --test-reporter=spec tests/disaster-recovery.test.mjs
```

测试只使用临时 SQLite、人工构造的财务数据和模拟的 Cloudflare HTTP，不读取或修改线上账目。它证明工具能处理仓库的完整当前财务结构，不等于已对某一真实生产备份完成验收。

- [Cloudflare D1 导入/导出、限制与运行时阻塞](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [Cloudflare D1 export API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/)
- [Cloudflare R2 objects list API](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/objects/methods/list/)
- [Node.js SQLite authorizer](https://nodejs.org/docs/latest-v24.x/api/sqlite.html#databasesetauthorizercallback)
