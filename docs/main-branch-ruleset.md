# 主分支保护规则

`.github/rulesets/main.json` 是可以导入 GitHub 的完整规则集。**提交文件本身不会启用服务器规则。** 启用必须由具有仓库 Administration 写权限的管理员完成，并通过 GitHub API 回读确认。

## 规则内容

- 对 `refs/heads/main` 强制通过 PR 合并，禁止删除和强制推送。
- 合并前必须基于最新 main 完成 `validate` 与 `mobile-webkit`。
- 检查来源固定为本仓库实际报告检查的 GitHub Actions App（ID 15368）。
- 不配置绕过者；代码讨论必须解决。
- 不要求第二个审批者，保持单人维护仓库可用。PR 和两项 CI 仍为必需。

Validate 和 Mobile WebKit 工作流不再使用工作流级路径过滤，文档、工具适配器或规则文件单独变化也会报告检查结果，防止必需检查永久停留在 Pending。

## 启用

先合并包含上述工作流的版本并确认两项 CI 成功。进入仓库 Settings → Rules → Rulesets，选择 New ruleset → Import a ruleset，导入 `.github/rulesets/main.json`，核对目标为 main、状态为 Active，再保存。

具备 Administration 写权限的 GitHub CLI 会话也可使用：

```sh
gh api --method POST repos/PTamako/kakebo_jp/rulesets --input .github/rulesets/main.json
```

如果同名规则已存在，应检查并更新该规则，不重复创建。不要扩大应用权限、加入绕过者或改变仓库可见性来绕开权限限制。

## 回读核验

使用 `GET /repos/PTamako/kakebo_jp/rulesets` 找到规则 ID，再读取 `/rulesets/{id}`：确认 enforcement、target、ref_name、bypass_actors 和 required_status_checks 与文件一致。另读取 `/rules/branches/main` 确认实际生效。无需尝试向 main 推送不合格提交或删除分支。

## 官方资料

- [规则集管理与 JSON 导入](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository)
- [规则集 REST API 与 Administration 权限](https://docs.github.com/en/rest/repos/rules)

当前工具连接若返回 `403 Resource not accessible by integration`，这是 GitHub 集成的管理权限限制。规则文件和 CI 准备可以完成，但不能据此声称服务器保护已启用。
