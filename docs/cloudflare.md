# Workers 与 D1 部署

1. 在自己的 Cloudflare 账户开通 Workers，创建名为 `agent-access-gateway` 的 D1 数据库，记下 Database ID 和 Account ID。首次使用 Workers 可能需要先选 workers.dev 子域名。**不用先在网页写 Worker**。本仓库默认假 ID 只能用于本地模拟器。
2. 创建范围最小的 API Token，仅选目标账户：**Account → Workers Scripts: Edit** 和 **Account → D1: Edit**。不创建域名路由，也不需要 Global API Key。不同账户设置可能另需只读权限；不要为省事改成全账户管理员。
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
