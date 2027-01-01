# Workers 与 D1 部署

1. 在自己的 Cloudflare 账户开通 Workers，创建名为 `agent-access-gateway` 的 D1 数据库，记下 Database ID 和 Account ID。首次使用 Workers 可能需要先选 workers.dev 子域名。在 Workers & Pages 手动建立同名的空壳 Worker `agent-access-gateway`（例如 Hello World）：资源级 API Token 不能创建新 Worker。不要选已有其他项目。仓库默认假 ID 只能用于本地模拟器。
2. 在 Manage Account → Account API Tokens 创建最小权限 Token，只选目标账户。Workers 选择 **Individual Workers / Editor（单个 Worker 编辑权限）**，范围仅上一步建立的 `agent-access-gateway`。D1 选择 **Account → D1: Edit**（迁移必须能读取和写入该账户的 D1；若界面只支持账户范围，承认它不是数据库级隔离，不要额外给其他账户权限）。不需要 Workers Admin、全账户 Workers Scripts Edit、DNS、Zones、Routes、Pages、KV、R2、Global API Key。后续部署不改原有路由。请参照 [Cloudflare 官方 Worker 细粒度权限](https://developers.cloudflare.com/workers/authorization/workers/)，权限名随 UI 改版可能有差别。若部署报权限不足，按具体 API 错误核对，不自动扩大权限。 如果你明确想让同一个 CI Token 复用于这个账户的其他 Worker、包括新建 Worker，可选择 **Workers product → Admin** + **Account → D1: Edit**；它同时能更新/删除账户内其他 Worker，泄露影响更大。仅在你接受此影响时使用，并保存在自己的 GitHub Secrets 中；推荐每项目专用的 Individual Workers Editor。
3. 项目 GitHub → Settings → Secrets and variables → Actions。**Repository secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`OWNER_TOKEN`、`CHALLENGE_KEY`。后两项是自己生成的两段不同的 32 字节以上随机值；不是 Cloudflare 密码，也不用于 SSH 登录。管理员密码库另存 OWNER_TOKEN，不要给 Agent，不要发到聊天框、issues 或 commit。可在可信电脑上各运行一次：`openssl rand -base64 32`。
4. **Repository variables**：`CLOUDFLARE_D1_DATABASE_ID` 值为上一步的 Database ID。确认要上线后才加 `CLOUDFLARE_AUTO_DEPLOY=true`。默认关闭。
5. GitHub Actions → **Verify, release and deploy** → **Run workflow** → 选择 main。先跑代码/真实 Worker/D1/隔离 SSHD 测试，再生成临时绑定配置、应用 D1 迁移并发布 Worker。未通过验证不部署。后续 main push 也走相同流程。PR 和其他分支/标签不会部署。数据库只迁移，不清空重建。OWNER_TOKEN 和 CHALLENGE_KEY 通过仅 runner 本地可读的临时 JSON 文件随 Worker 同一版本发布，不在源码中。部署失败不要打开 SSH 生产路径。
6. 打开自己的 HTTPS Worker 地址，在手机浏览器输入 OWNER_TOKEN（仅保存在页面内存）。页面被锁定或关闭后需重新输入。可选将网页添加到主屏幕。**可选 Bark 只用作通知**：在 Worker Settings 的 Secrets 里设置 `BARK_DEVICE_KEY`，指向自己控制的 Bark 设备，每个新获验签的申请只发一次泛化提醒，经 api.day.app。未设置不发推送。推送不代表授权；回网页逐条确认。当前没有原生 Face ID、Web Push 或 F-Droid App，也没有在你的手机上实测送达。

## 在本地先跑，不上云

仓库根目录在 `.dev.vars` 中放两段独立随机值：`OWNER_TOKEN=...` 和 `CHALLENGE_KEY=...`（该文件已忽略）。然后：

```sh
npm ci
npm run db:local
npm run dev   # Wrangler 默认只监听本机；不要转发此开发端口
```

控制面与 sshd 公网连通性是两件事。已有 SSH over Tunnel、私网或直连路径照旧；生产设备到 Worker 使用系统信任的 HTTPS，不允许跳过证书/主机名检查。不要为了配置这个项目暴露原始 ADB 或共享 sudo。
