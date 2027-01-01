# Workers 与 D1 部署

1. 在自己的 Cloudflare 账户开通 Workers，创建名为 `agent-access-gateway` 的 D1 数据库，记下 Database ID 和 Account ID。首次使用 Workers 可能需要先选 workers.dev 子域名。在 Workers & Pages 手动建立同名的空壳 Worker `agent-access-gateway`（例如 Hello World）：资源级 API Token 不能创建新 Worker。不要选已有其他项目。仓库默认假 ID 只能用于本地模拟器。
2. 在 Manage Account → Account API Tokens 创建最小权限 Token，只选目标账户。Workers 选择 **Individual Workers / Editor（单个 Worker 编辑权限）**，范围仅上一步建立的 `agent-access-gateway`。D1 选择 **Account → D1: Edit**（迁移必须能读取和写入该账户的 D1；若界面只支持账户范围，承认它不是数据库级隔离，不要额外给其他账户权限）。不需要 Workers Admin、全账户 Workers Scripts Edit、DNS、Zones、Routes、Pages、KV、R2、Global API Key。后续部署不改原有路由。请参照 [Cloudflare 官方 Worker 细粒度权限](https://developers.cloudflare.com/workers/authorization/workers/)，权限名随 UI 改版可能有差别。若部署报权限不足，按具体 API 错误核对，不自动扩大权限。 如果你明确想让同一个 CI Token 复用于这个账户的其他 Worker、包括新建 Worker，可选择 **Workers product → Admin** + **Account → D1: Edit**；它同时能更新/删除账户内其他 Worker，泄露影响更大。仅在你接受此影响时使用，并保存在自己的 GitHub Secrets 中；推荐每项目专用的 Individual Workers Editor。
3. 项目 GitHub → Settings → Secrets and variables → Actions。**Repository secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_D1_DATABASE_ID`（优先；若已建同名 Repository variable，无需重做）。Database ID 是资源标识符，不是数据库访问凭据；实际 ID 不写入公开源码，工作流还会遮罩日志。无需添加应用密码或其他运行时 Secret 到 GitHub。
4. **Repository variables**：确认要上线后才加 `CLOUDFLARE_AUTO_DEPLOY=true`，默认关闭。D1 ID 若已放在 Variables 也兼容，Secrets 优先。
5. GitHub Actions → **Verify, release and deploy** → **Run workflow** → 选择 main。先跑代码/真实 Worker/D1/隔离 SSHD 测试，再校验目标数据库、应用 D1 迁移并发布 Worker；未通过验证不会部署。后续 main push 同样遵守开关；PR 和其他分支不会部署。数据库只迁移，不清空重建。Wrangler 使用 `--keep-vars` 保留你在 Worker 管理面板自行配置的变量，普通部署不会删除 Worker Secrets，也不会覆盖任何运行时密钥。
6. 首次部署后没有管理密码，网页处于**锁定**状态，无人能注册或初始化一个管理员。你可自行绑定 HTTPS 自定义域名，然后到 Cloudflare **Workers & Pages → agent-access-gateway → Settings → Variables and Secrets → Add**，选择 **Secret**，名称 `ADMIN_PASSWORD`，值就是你自选的管理页登录密码（至少 16 字符、最多 128 字符且 UTF-8 不超过 256 字节，推荐密码管理器生成的长密码）。只填 Cloudflare 界面，不给 GitHub、不贴聊天。管理页默认位于 https://你的域名/console，直接输入该密码登录，不需要用户名、邀请码或额外初始化。服务器首次正确登录时自动生成随机签名 key 与独立会话 key，保存在私有 D1，以后自动沿用。无需 CHALLENGE_KEY、OWNER_TOKEN 等 Secret。日后更改 Cloudflare 里的 ADMIN_PASSWORD，旧会话随即不能在新版本服务上使用，重新登录即可；不要复用旧密码。移除或设置不合格的密码会锁定管理和设备授权接口。

**可选自定义管理地址**：在同一个 Worker 的 Variables and Secrets 中添加 Secret ADMIN_PATH，例如 /my-panel-8f2b（以斜线开头，只允许一个 1–64 字符的 ASCII 字母/数字/短横线/下划线路径段，首字符为字母或数字；禁止根路径、/api、/auth、/admin、/ui，不加尾斜线或其他网址组成部分）。保存并部署 Worker 设置后，收藏新的 HTTPS 地址。未设置时为 /console；设置不合法则管理入口关闭，不自动恢复默认路径，纠正或移除该设置即可。公开根路径仅展示隔离的 Neon Swarm 静态小游戏，不显示项目名、设置状态、登录链接或其他元数据。旧入口及旧的无前缀管理/登录接口返回 404，也不会重定向。修改路径不改变密码、已有授权/D1 或有效的 __Host-aag 会话；同一域名下的原会话未过期时可直接在新入口使用，也可退出重新登录。路径不是认证机制，仍必须输入强密码或持有有效会话。自定义路径不要写进 GitHub、公开文档或通知。

**登录保护**：同一 IPv4 地址/IPv6 /64 的首次尝试开启 15 分钟固定窗口。最多允许 5 次未成功的尝试；之后包括正确密码在内均短期返回 429 与 Retry-After，等待剩余时间才能重试。窗口内成功登录会清除该来源计数；并发请求原子预占次数，失败后反复重试不会延长锁定。不会因为某一个来源被锁而封锁整个站。应用只使用 Cloudflare 公共边缘可信的 CF-Connecting-IP，不采用用户提供的转发 IP 头。应用本身不写入原密码、原始 IP 或管理路径（Cloudflare 的访问日志和浏览器历史可能仍保留访问网址）；失败和限流的审计记录分别进行 15 分钟聚合限频。分布式攻击仍可能消耗请求/存储配额，建议同时在 Cloudflare Edge 配置与自己管理入口匹配的限速防护；路径隐蔽不能替代强密码、防暴力破解或边缘限速。

**设备信任匹配码**：在管理网页「设备信任」设置可重复匹配码（至少16字符），无需 Worker/GitHub Secret；码只允许请求新的待审批设备，不能自动授予管理/SSH/Sudo。设置后不可回显、更换/关闭会撤销未登记申请。没有启用匹配码时默认拒绝新登记。新设备运行 register 命令并在隐藏提示输入匹配码，核对指纹后人工点信任。

**可选运行时变量**：在同一个 Worker 的 Settings → Variables and Secrets 里用普通 Text 变量设置数字，省略或无效值安全回到默认值；部署保留变量。无需放到 GitHub。

| 变量 | 默认 | 允许范围和作用 |
| --- | ---: | --- |
| PENDING_DEVICE_LIMIT | 100 | 1–10000。新有效申请加入时原子 FIFO 淘汰最老未审批；降低容量时滚动清理未审批，已批准/注册身份从不自动淘汰。 |
| AUDIT_LOG_LIMIT | 10000 | 1–100000。只保留最新至多此条数的审计。 |
| AUDIT_LOG_RETENTION_DAYS | 30 | 1–365 天。超过天数或者条数超额的审计都会清理；即保留近期内至多指定条数。 |
| PAIR_RETENTION_HOURS | 24 | 1–168 小时。已失效的临时申请历史保留时间。 |
| GRANT_RETENTION_HOURS | 168 | 1–720 小时。终态历史授权保留时间；不能影响仍有效的许可。 |

D1 每天定时4次维护（UTC 每6小时的第17分钟），有实际授权/已验证请求或主人访问时最多每15分钟补一次有界清理。审计每次最多分4批、每批500条滚动删除，可能暂时超出限额；超过规定天数的也会滚动清理。失效会话、限流桶、淘汰墓碑、过期申请及终态历史授权逐批清理；旧挑战本身无状态。无已登记设备总数量上限，不因清理删除有效凭据或正式身份。仅停用设备的人工移除会忘记该身份；审计滚动不等于解除权限。敏感运维如需更久审计可在清理前自行保存 D1 审计记录（避免导出其他秘密表）。当前管理页展示最近100条审计；无自动归档服务。

**可选通知**：登录管理页 → 通知设置，按需配置 Bark、Telegram、PushPlus、Server酱。默认关闭，不需要新增 Worker Secret。已有 `BARK_DEVICE_KEY` 兼容，不重复投递。推送只提醒，不携带管理路径、设备或审批凭据。见[配置与验证步骤](notifications.md)。

## 在本地先跑，不上云

仓库根目录在 `.dev.vars` 中放仅用于本地测试的强密码 `ADMIN_PASSWORD=...`（该文件已忽略，不使用生产密码）。然后：

```sh
npm ci
npm run db:local
npm run dev   # Wrangler 默认只监听本机；不要转发此开发端口
```

控制面与 sshd 公网连通性是两件事。已有 SSH over Tunnel、私网或直连路径照旧；生产设备到 Worker 使用系统信任的 HTTPS，不允许跳过证书/主机名检查。不要为了配置这个项目暴露原始 ADB 或共享 sudo。

**自 v0.2.1 起：** 迁移 `0005` 不重建 devices 表。只删除无已登记凭据、无关联授权、无已批准或已登记配对的旧占位，移除旧注册码摘要/到期字段和专用索引。已登记和已停用的正式设备、配对、操作许可、会话和审计均保留。迁移后不得部署依赖旧字段的 v0.2.0 服务端；如需完整回滚，须连同数据库恢复到迁移前一致时点。
