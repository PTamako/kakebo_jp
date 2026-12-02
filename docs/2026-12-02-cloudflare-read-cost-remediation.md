# Cloudflare 周报后续：家計簿读取成本整改

本轮以 `ee0b9aa8baf766e4d45cd335fed1112980f3f6fd`（#421）为基线，保留当天已经上线的提醒规则：只在**超过上限**或**低于下限**时触发。没有数据库迁移；Cron 时间和频率、Billing、正式 R2、milkssales 不在本次代码修改范围。

## 可验证的读取改进

### 表存在性检查

运行时多处 `sqlite_master` 扫描改为 D1 支持的 `PRAGMA table_list`，同一处的多张表检查合并为一次元数据查询。单表检查使用带表名的 PRAGMA，避免传回无关元数据。仅接受固定格式的标识符，只认 main schema 的实体表，视图和临时表不能通过表存在性门禁。

没有跨请求缓存，也没有把数据库绑定、Promise 或财务数据放进全局缓存。每次检查都可立即看到后续迁移，preview/production 的绑定不会共享元数据状态。查询失败继续作为错误暴露，不能把读取失败误记为表不存在。

2026-12-02 对正式 D1 执行的只读对照（同一张 `family_financial_accounts` 表）：

| 查询 | rows_read | rows_written | 单次 SQL duration |
| --- | ---: | ---: | ---: |
| `SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_financial_accounts'` | 787 | 0 | 0.3826 ms |
| `PRAGMA table_list('family_financial_accounts')` | 0 | 0 | 0.1347 ms |
| `PRAGMA table_list` | 0 | 0 | 0.7533 ms |

API 三次均返回 `changed_db: false`。时间为单样本，不能推导稳定的延迟倍数；读行差异是此次实际观测。元数据查询仍有请求和执行开销，不能当作完全免费。统计接口的支付归属判断、旧版导入/备份检查以及成员资产投影共享这个实现，原有财务分类及兼容旧 schema 的行为保持。

参考：[Cloudflare D1 SQL statements / PRAGMA table_list](https://developers.cloudflare.com/d1/sql-api/sql-statements/)。

### 私有预付余额提醒

私有 HomeFlow 桥接此前为提醒生成完整的预付 UI 报表，计算月内活动、最近交易，再逐张卡验证归属。现在只对启用提醒的卡查询当前余额，归属条件和余额在同一个 SELECT 内完成。

- Legacy 余额保留期初日期/entry ID 锚点、转入/转出有效日期、自转账排除和积分收入规则。
- 成员余额保留 journal、个人充值及订正、积分充值与退款分量；各分量和最终余额继续检查安全整数，异常时不发出余额。
- 当前家庭、本人、非归档条件在查询中生效；陈旧提醒设置不能读取配偶或另一家庭的余额。
- 最多 100 张启用卡；使用 `json_each` 传入集合，只有 4 个或 3 个绑定参数，不突破 D1 每条语句 100 个参数的限制。

在合成 SQLite 账本中，当前余额与原完整报表一致；100 张 legacy 卡的快照由原路径的 107 次读取降到 **5 次**，100 张成员卡固定 **3 次**；未启用提醒时只读身份和设置两次。数量包含身份、设置和 schema 检查。这是本地语句数量验证，不是已部署后的真实账单节省量。实际 `rows_read`、CPU 和总调用量需在上线后以相同完整窗口复查。

## NAV 与私有桥接发布边界

NAV 的两个既有 Cron 保持原状。代码审查确认早间会跳过已有目标交易日官方净值，Daiwa 实验仍默认关闭；本轮没有通过提高/降低 Cron 频率来改变账务任务。NAV 的基准 CPU 与供应商请求延迟不能互相等同；本次不宣称已经测得 NAV CPU 降幅。

2026-12-02 **06:36:40 UTC / 15:36:40 JST**，协调发布步骤已在 Workers Builds 应用并回读以下 NAV 路径过滤；只有 `modified_on`、`path_includes`、`path_excludes` 变化：

```json
{
  "path_includes": [
    "workers/*", "functions/*", "src/*", "wrangler.nav.toml",
    "package.json", "package-lock.json", ".node-version", ".npmrc", "tooling/*"
  ],
  "path_excludes": ["*.vue", "*.css"]
}
```

覆盖入口 `workers/fund-nav-cron.js`、`functions/api/` 下的 NAV/固定费/变动账单/SBI/heartbeat 模块、`src/` 的日期/节假日/金融规则及其递归导入；同时覆盖 Wrangler、Node、依赖锁文件和本地构建工具。未来增加新的根目录依赖或改变导入类型时，须同步复核过滤器。纯 Vue/CSS 修改不应单独触发 NAV 构建；这不是 Pages 构建过滤器。

回滚过滤器为 `path_includes: ["*"]`、`path_excludes: []`。原 `npm run verify:release` 门禁、部署命令、main 分支、Cron、绑定和缓存设置均保留。本次 API 代码合并会自然触发一次 NAV 构建，**不要再手动重复部署 NAV**。

私有 `kakeibo-homeflow-bridge` 仍使用原手动 `Deploy Private Kakeibo Bridge` 工作流。本次余额投影与 schema helper 被其导入，Pages 上线不能替代私有桥接发布。PR 的桥接检查现在覆盖这些导入路径及新增投影回归；不新增自动生产发布入口。

## 验收与回滚

发布前运行完整 `npm run verify:release`，以及私有桥接和 NAV 的 Wrangler dry-run。新增 SQLite 测试覆盖余额等价、归属/归档隔离、100 卡参数/语句上限、迁移后即时可见、跨绑定隔离和失败关闭。原有严格上下限提醒与审批/记账测试继续执行。

合并后由协调发布步骤记录 Pages、桥接、NAV 的提交/部署 ID 和完成时间；本文件本身不证明生产已运行新代码。无需执行 D1 迁移。出现回归时回滚应用部署到经过核验的上一版本；本轮没有需要反向执行的数据变更。
