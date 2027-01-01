> **AAG 2.0 coherent development candidate (not deployed)**: [architecture, component pins and real acceptance workflow](docs/aag2/integration.md). Build the separate v2 application with `node scripts/build-aag2-service.mjs`. V2 uses a fresh schema and does not route to the legacy approval API. The existing release/deploy instructions below describe the historical 0.x implementation, not this candidate.

# <img src="web/assets/aag-favicon.svg" width="44" height="44" alt="" valign="middle"> Agent Access Gateway

**先在手机批准，再用标准 SSH 直连设备。** 只把“能不能做”交给 Cloudflare Workers；屏幕、文件、终端内容和 SSH 私钥均不经过授权中心。设备不用保存每个 AI 的长期公钥，更不需要共享管理员账户。

**v0.2.1 的实际权限刻意很小：** 专用账户每次只返回固定的非交互状态；在 5 分钟登录许可内可以多次新建连接。另有一个需要单独批准的特权示范动作 `/usr/bin/id -u`，由本机管理员显式启动一次执行器。没有任意 shell、远程 sudo、ADB 或 Cloud-Phone 操作接口。

```mermaid
sequenceDiagram
    participant A as Agent / Go CLI
    participant W as Worker + D1
    participant U as 你的随身手机
    participant S as 目标主机 / OpenSSH
    A->>W: 对限时随机挑战签名（设备、身份、动作）
    W-->>U: 可选手机通知；无推送也可打开管理页
    U->>W: 核对目标，允许或拒绝
    A->>S: 标准 SSH 客户端直接连接
    S->>W: 用本机凭据核验这把公钥是否有许可
    W-->>S: 允许 / 拒绝
    S-->>A: 仅返回本机固定动作的结果
```

### 第一次试用

1. **在云端建控制面。** [Workers / D1 / GitHub 设置](docs/cloudflare.md)。无需运行一台中转服务器。
2. **在手机浏览器打开管理页（默认 https://你的域名/console）。** 公开首页是隔离的 Neon Swarm 静态小游戏，不链接管理页。可在 Worker 面板添加 ADMIN_PATH Secret 自定义管理地址，详见 [部署设置](docs/cloudflare.md)。 先在自己的 Cloudflare Worker Settings → Variables and Secrets 中设置 Secret `ADMIN_PASSWORD`（自己的登录密码，至少 16 字符），网页用该密码直接登录。不注册、不设用户名，不经过 GitHub。在「设备信任」页设置自己的可重复匹配码（至少16字符），它只允许新设备提交待审批申请，不是管理员密码，也不会直接放行设备。登记 Agent 的 **Ed25519 公钥**；不要上传私钥。
3. **在一台干净的 Linux 测试机安装。** 先运行 Linux 二进制的 `aag install`（默认仅显示计划）。查看 [Linux 安装、有效配置检查和卸载](docs/linux.md)。保留原管理员 SSH 会话；首先看安装计划。安装后执行 sudo /usr/local/libexec/aag register --origin https://你的域名 --device test-vps，按隐藏提示输入匹配码，不要拼在命令里。终端显示 SHA256 指纹，手机管理页看到同一条待审批记录，核对完整指纹再选择信任。CLI 自动领取设备专属凭据；设备登记信任和后面的每次操作批准是两回事。
4. **用 CLI 申请**，在随身手机看清是谁、哪台机器、做什么后批准。不是在被控设备上点。然后通过既有网络路径执行 `ssh -o IdentitiesOnly=yes -i <专用私钥> agent@<目标主机> status`。仅仅发起普通 SSH 登录不会创建申请或触发推送。
5. **撤销验收。** 关闭旧的 SSH 连接，从一条全新连接重试，应被拒绝。登录许可 5 分钟有效；每个新的身份认证都要在线核验，断网不接受新的登录。不要将它理解成终止已建立的连接。[威胁边界和验收](docs/security.md)

| 角色                   | 工具                                                                  | 操作位置                                                      |
| ---------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- |
| 所有者                 | 手机管理网页                                                          | 管理公钥、设备、审批和审计                                    |
| Dot、Muse 或其他请求者 | 对应操作系统的 `aag` + OpenSSH                                        | 安装在请求者自己的云电脑，不共享私钥                          |
| 目标主机               | Linux `aag` + sshd                                                    | 在设备端执行硬限制                                            |
| 发布物                 | [Releases](https://github.com/mairiqiu/agent-access-gateway/releases) | Linux/macOS/Windows 的 amd64、arm64；目标设备安装仅支持 Linux |

[CLI 参数与示例](CLI.md) · [协议与状态机](docs/protocol.md) · [Cloudflare 设置](docs/cloudflare.md) · [Linux 部署](docs/linux.md) · [边界](docs/security.md) · [实测与未验证项](docs/validation.md)

### 管理台

设备管理支持可重复匹配码、指纹待审批、停用、明确移除与分页；默认未设置匹配码则拒绝新登记。管理员可在 Worker Settings 设置 PENDING_DEVICE_LIMIT（默认100，FIFO仅滚动未审批）、AUDIT_LOG_LIMIT（默认10000条）及 AUDIT_LOG_RETENTION_DAYS（默认30天）。详见 [部署参数](docs/cloudflare.md)。

基于真实 [Soybean Admin v2.3.1](https://github.com/soybeanjs/soybean-admin/tree/v2.3.1)（MIT）的登录、侧栏、页头和主题组件，以及官方示例的通用资源表格；使用 Vue 3 与 Naive UI；桌面侧栏可折叠，手机左上角菜单展开左侧抽屉。支持浅色、深色、跟随系统及本地主题设置。审批确认、设备和 Agent 独立管理及审计保持原权限；自托管构建，不依赖外部 CDN。[UI 架构、构建及浏览器验收](docs/ui.md)

**可选手机提醒：** 在管理页「通知设置」配置自建 Bark、Telegram、PushPlus 或 Server酱，可多选。先点测试，从自己的书签进入审批。[配置与验证步骤](docs/notifications.md)

### 从源码验证

依赖：Node 24、`go.mod` 声明版本或更新的 Go、OpenSSH；完整 SSHD 验收另需 Docker。在仓库根运行：

```sh
npm ci
npm test                         # 真 workerd + D1，本地临时数据库
go test ./... && go vet ./...
mkdir -p bin
go build -tags aagfixture -o bin/aag-fixture ./cmd/aag
AAG_E2E_BIN="$PWD/bin/aag-fixture" node --test test/cli.e2e.mjs
npx playwright-core install chromium
AAG_E2E_BIN="$PWD/bin/aag-fixture" npm run test:browser
CGO_ENABLED=0 go build -o bin/aag ./cmd/aag
bash scripts/sshd-test-docker.sh "$PWD/bin/aag"
```

`aagfixture` 只用于回环测试，**不发布**。PR 不接触部署凭据；发布必须通过 CI。普通 main push 只验证（并按显式开关部署 Worker）；发布者须另交一次只改 `.release/request.json` 的单独 main 提交，内容如 `{"version":"0.2.1"}`，版本须匹配 package.json 和 Go CLI。成功构建后由 Actions 创建 tag 和 Release；已有同提交完整版本则不修改。生产前做设备兼容性检查、配置备份和独立安全审查。本仓库不包含任何真实主机、凭据或客户信息。
