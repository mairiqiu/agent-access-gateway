# v0.1 本地验收 / 交接

| 验收 | 环境与结果 |
|---|---|
| 签名挑战、待批/允许/拒绝/撤销/过期、不同密钥/设备、停用后不复活、管理员跨站拒绝、审计 | 本地实际 workerd 及 D1，通过 |
| 两次并发领取同一特权许可 | D1 原子变更；一方领取成功、另一方无任务，通过 |
| 真实 OpenSSH 密钥 + Go 二进制申请 → D1 → owner 批准 → 设备 lookup → 撤销 | 同一云机回环网络、临时 fixture 身份，通过；未连接任何真实 NAS、VPS |
| 单次特权执行器 | Linux 用户命名空间中的 root，以临时本地凭据运行固定 /usr/bin/id -u，第二次领取无任务 |
| 管理密码与独立会话 | 实际 workerd+D1：无密码锁定且无注册入口、登录后随机 key 原子产生、密码变更使旧会话失效、旧 Bearer 拒绝、CSRF、会话过期和退出、原子每来源 5 次失败限流、成功重置、过期、并发隔离及匿名审计。默认/自定义管理地址、无效配置关闭、旧路由通用 404、公开首页不暴露信息。 |
| Vue3 + Naive UI 实际 Chromium 流程 | 合成测试密码、Cookie、默认/自定义管理路径、真实 OpenSSH 密钥和 Go CLI、登记两台设备、签名申请、确认/取消/批准/撤销/拒绝、CLI 验证权限、单次 root-status 审批/领取/重放拒绝、Agent/设备启停、审计、登出与限流通过；桌面 1440px / 手机 390px，零 CSP/JS 安全异常、零外部浏览器请求 |
| Go 测试、race/vet、各目标构建 | Linux x64 跑测试；Linux、Windows、macOS × amd64/arm64 编译；非 Linux 平台未实机运行 |
| 安装计划、OpenSSH 策略 | plan 不改系统；真实 sshd -t/-T 检验专用户权限和不同来源下恢复账户配置不变 |
| 真 SSH 客户端→多 UID sshd 握手、安装回退、卸载 | v0.1.0 [GitHub Actions](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53103883543) 实际 Docker OpenSSH 验收通过。Docker 使用本地模拟授权回复、生产二进制及真实 sshd；不操作真实 NAS/VPS |
| Workers 配置 / 迁移 | Wrangler 本地 D1 迁移与 Worker dry-run 通过；真实云部署、手机推送与手机浏览器验收须在所有者自己的部署上完成 |

此版本是隔离验证的最小授权门，不是生产堡垒机。后续若要支持 NAS 厂商系统、云身份登录（Passkey）、主动终止已开会话、Web Push、Cloud-Phone 的设备动作授权或额外的高权限操作，需要各自的适配和测试。不要为临时好用放开 root shell。
