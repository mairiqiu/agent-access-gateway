# AAG 2.0 界面候选（独立开发分支）

**不是正式发布，也不连接现有 v0.2.1 数据。** 此分支只提供新的前端应用和两个本地验收入口；当前 main 的 Worker、公开 Neon Swarm、登录路径、原有数据库与客户端不变。下一步须与 AAG2 Host 和 Hub 的正式部署集成，不可直接部署本分支覆盖现有服务。

## 实际界面

继承现有 Soybean Admin v2.3.1 官方模板布局、侧栏、密码登录、日夜/系统主题、Naive UI 通用资源列表与列设置、移动端左侧抽屉，以及已经选择的盾牌/开门矢量 Logo。页面全部使用现有 ResourceTableCard / 原生表格、表单、对话框，而不是新造另一套组件。上游来源与 MIT 许可见 [UI 说明](../ui.md)。

| 管理页面 | 行为与安全边界 |
| --- | --- |
| 设备管理 | 匹配码生成/轮换、CLI 待审批、完整指纹核对、独立待审批/信任/历史；不提供手动登记设备。 |
| Agent 身份 | 管理员登记标准 OpenSSH Ed25519 公钥和停用；不接受私钥。 |
| 会话管理 | 查看待审批、有效、历史；批准的是明确工作区及有效期。撤销/强制结束许可后等待 Host 报告停止，绝不根据控制面状态推断进程已经结束。 |
| 目录授权 | 从 Hub 的不可变申请快照显示宿主目录、隔离区目标、RO/RW、Agent、设备、会话和截止时间。路径未知不能批准；撤销需等待 Host 回执。 |
| 资源与访问策略 | 仅声明确切资源；实际路径仍需 Host 本地允许列表独立核验。会话/目录策略精确绑定身份、设备、资源、模式、TTL；无匹配默认拒绝。自动允许明确标记为跳过逐次审批；不允许任意宿主 shell。 |
| 特权审批 | 当前候选仅支持 `fixture-stat` 对固定 `host-private-marker` 查询权限位，仅拒绝或逐次审批，不允许自动批准、自由命令、任意参数或 root shell。已领取凭证不代表已执行。 |
| 通知设置 | 复用当前真实自建 Bark、Telegram、PushPlus、Server酱设置，凭据不回读。通知片段仅在已认证后定位对应只读详情，不能自动批准。 |
| 审计日志 | 分页读取 Hub 已记录事件、对象、时间和明确授权范围。Host 回执只显示已记录事实和时间，不显示原始命令、输出或密钥。 |

所有修改都通过显式确认窗口（核对全部身份/范围/路径/截止时间，再勾选确认）调用 Hub；不在 UI 乐观修改权限状态，失败时禁止继续操作直到刷新重新确认。实际权限检查、撤销和执行必须在服务端及目标 Host 强制实施。

## 版本化数据源

- 合约 `aag-hub/2.0-candidate.2`：Hub 分支 `feature/aag2-hub`，已验收固定提交 `e154a34268dec06f20e20a3358757d883dfe1619`。真实 Fetch 入口 `web/aag2/main.ts`，管理 API 固定 `/api/v2/admin/`；认证和通知使用配置好的管理前缀。只有当前同源 Cookie + 内存 CSRF 可以提交写入。
- `wire-source.ts` 严格规范化状态、ID、时间、冻结目录路径与固定动作 scope。缺失或无法核实范围时拒绝批准。列表每批 100 条、透明提示加载更多；没有静默截断或全量反复轮询审计。
- `models.ts` 是表现层类型，不是授权契约；`intent.ts` 负责明确确认内容及非授权性防误触校验。Hub 事务及 Host 安全边界才具有授权效力。
- Host 的 `host_outcome` 和 `host_outcome_at` 只在 Hub 已记录签名回执后显示；缺失、尚未回执、不认识的状态一律显示未确认。Hub 认可的 session/stopped、directory/mounted/removed、command/completed/failed 各有独立状态。界面验收中的 Host 回执由一次性测试签名请求模拟，**不证明真实设备进程实际结束**；crun 执行层验收独立进行。
- `web/aag2/fixture-main.ts` 是独立、本机、全内存模拟入口，文件中所有名称、密码、记录均为合成测试数据。它不含任何网络调用，拒绝非回环主机，不进入真实候选 bundle。模拟版明确标记“隔离界面演示”。

## 本机验收

Node 24，Go/SSH Host 独立在其他分支测试。

```bash
npm ci
npx playwright-core install --with-deps chromium
node scripts/build-aag2-ui.mjs --fixture
node --test test/aag2-ui.fixture.e2e.mjs

node scripts/build-aag2-ui.mjs
# 必须是独立、已检出的固定 Hub 候选源码路径；不接受在线 URL。
AAG2_HUB_CHECKOUT=/absolute/path/to/pinned-aag2-hub \
  node --test test/aag2-ui.hub.e2e.mjs
```

浏览器集成测试只建立一次性本机 TLS 监听、临时签名密钥及 fresh D1；直接走真实候选 Worker 的设备、身份、公钥、会话、目录和固定命令审批、单次消费、Host 签名回执、撤销、审计、移动端及退出路径。禁止访问任何生产地址或发送真实推送。临时 TLS 证书仅用于该回环测试。正式 UI 未部署，生产签名/密码/数据/设备均未使用。测试支持 `AAG_BROWSER` 指定本机 Chromium；`AAG2_UI_CAPTURES` 仅向源码之外保存经过检查的测试截图。
