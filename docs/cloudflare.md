# Workers 与 D1 部署

1. 在自己的 Cloudflare 账户开通 Workers，创建名为 `agent-access-gateway` 的 D1 数据库，记下 Database ID 和 Account ID。首次使用 Workers 可能需要先选 workers.dev 子域名。在 Workers & Pages 手动建立同名的空壳 Worker `agent-access-gateway`（例如 Hello World）：资源级 API Token 不能创建新 Worker。不要选已有其他项目。仓库默认假 ID 只能用于本地模拟器。
2. 在 Manage Account → Account API Tokens 创建最小权限 Token，只选目标账户。Workers 选择 **Individual Workers / Editor（单个 Worker 编辑权限）**，范围仅上一步建立的 `agent-access-gateway`。D1 选择 **Account → D1: Edit**（迁移必须能读取和写入该账户的 D1；若界面只支持账户范围，承认它不是数据库级隔离，不要额外给其他账户权限）。不需要 Workers Admin、全账户 Workers Scripts Edit、DNS、Zones、Routes、Pages、KV、R2、Global API Key。后续部署不改原有路由。请参照 [Cloudflare 官方 Worker 细粒度权限](https://developers.cloudflare.com/workers/authorization/workers/)，权限名随 UI 改版可能有差别。若部署报权限不足，按具体 API 错误核对，不自动扩大权限。 如果你明确想让同一个 CI Token 复用于这个账户的其他 Worker、包括新建 Worker，可选择 **Workers product → Admin** + **Account → D1: Edit**；它同时能更新/删除账户内其他 Worker，泄露影响更大。仅在你接受此影响时使用，并保存在自己的 GitHub Secrets 中；推荐每项目专用的 Individual Workers Editor。
3. 项目 GitHub → Settings → Secrets and variables → Actions。**Repository secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_D1_DATABASE_ID`（优先；若已建同名 Repository variable，无需重做）。Database ID 是资源标识符，不是数据库访问凭据；实际 ID 不写入公开源码，工作流还会遮罩日志。无需添加应用密码或其他运行时 Secret 到 GitHub。
4. **Repository variables**：确认要上线后才加 `CLOUDFLARE_AUTO_DEPLOY=true`，默认关闭。D1 ID 若已放在 Variables 也兼容，Secrets 优先。
5. GitHub Actions → **Verify, release and deploy** → **Run workflow** → 选择 main。先跑代码/真实 Worker/D1/隔离 SSHD 测试，再校验目标数据库、应用 D1 迁移并发布 Worker；未通过验证不会部署。后续 main push 同样遵守开关；PR 和其他分支不会部署。数据库只迁移，不清空重建。Wrangler 使用 `--keep-vars` 保留你在 Worker 管理面板自行配置的变量，普通部署不会删除 Worker Secrets，也不会覆盖任何运行时密钥。
6. 首次部署后没有管理密码，网页处于**锁定**状态，无人能注册或初始化一个管理员。你可自行绑定 HTTPS 自定义域名，然后到 Cloudflare **Workers & Pages → agent-access-gateway → Settings → Variables and Secrets → Add**，选择 **Secret**，名称 `ADMIN_PASSWORD`，值就是你自选的管理页登录密码（至少 16 字符、最多 128 字符且 UTF-8 不超过 256 字节，推荐密码管理器生成的长密码）。只填 Cloudflare 界面，不给 GitHub、不贴聊天。打开 HTTPS 管理页直接输入该密码登录，不需要用户名、邀请码或额外初始化。服务器首次正确登录时自动生成随机签名 key 与独立会话 key，保存在私有 D1，以后自动沿用。无需 CHALLENGE_KEY、OWNER_TOKEN 等 Secret。日后更改 Cloudflare 里的 ADMIN_PASSWORD，旧会话随即不能在新版本服务上使用，重新登录即可；不要复用旧密码。移除或设置不合格的密码会锁定管理和设备授权接口。

**可选 Bark 只用作通知**：在 Worker Settings 的 Secrets 设置 `BARK_DEVICE_KEY`，每个新验签的申请只发一次泛化提醒，经 api.day.app。未设置不发推送；回管理页逐条确认。当前无原生 Face ID、Web Push 或 F-Droid App，实际手机送达待验证。

## 在本地先跑，不上云

仓库根目录在 `.dev.vars` 中放仅用于本地测试的强密码 `ADMIN_PASSWORD=...`（该文件已忽略，不使用生产密码）。然后：

```sh
npm ci
npm run db:local
npm run dev   # Wrangler 默认只监听本机；不要转发此开发端口
```

控制面与 sshd 公网连通性是两件事。已有 SSH over Tunnel、私网或直连路径照旧；生产设备到 Worker 使用系统信任的 HTTPS，不允许跳过证书/主机名检查。不要为了配置这个项目暴露原始 ADB 或共享 sudo。
