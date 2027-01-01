# 管理端 UI（Vue 3 + Naive UI）

管理台基于 [Soybean Admin v2.3.1](https://github.com/soybeanjs/soybean-admin/releases/tag/v2.3.1)（MIT）、Vue 3 与 Naive UI。官方 `main` 只保留基础框架；列表页参考的是同一版本 [`example` 分支的用户管理页](https://github.com/soybeanjs/soybean-admin/blob/bb58386b3b994f1b92bd0ac34ec539341e2c0d0a/src/views/manage/user/index.vue)，不是在旧卡片上换颜色。

| 入口 | 复用的上游结构 | 这里保留的业务区别 |
| --- | --- | --- |
| 登录 | [原版登录卡、WaveBg、密码表单、主题切换](../web/vendor/soybean-login/PROVENANCE.md) | 只有管理员密码，没有注册、演示账号或找回密码流程 |
| 框架与导航 | [AdminLayout](../web/vendor/soybean-layout/UPSTREAM.md)、[导航与页头](../web/vendor/soybean-chrome/UPSTREAM.md)、[主题系统](../web/vendor/soybean-theme/PROVENANCE.md) | 只列授权中心的五个入口；小屏侧栏仍可从左侧打开 |
| 设备、审批、Agent、审计 | [用户管理表格和工具栏](../web/vendor/soybean-resources/PROVENANCE.md)：NCard、TableHeaderOperation、NDataTable 与分页 | 不把通用“新增/删除”映射到受保护动作，设备只能由 CLI 申请；各表有自己的列、指纹及确认动作 |
| 通知与外观 | Naive UI 分段页签、SettingItem、表单开关与官方外观抽屉 | 只管理自己的通知服务；不导入模板的演示页面与数据 |

上游框架固定在 `af8c2d7`，资源页示例固定在 `bb58386`；各 vendored 目录记录了源路径、适配和许可。

桌面侧栏可折叠；手机端点击左上角按钮打开左侧 Naive UI 模态抽屉，点击遮罩、关闭按钮或 Escape 关闭，选择菜单自动关闭并恢复焦点。支持浅色、深色、跟随系统、主题强调色与边角调整，点击顶栏设置展开外观抽屉；仅保存经校验的外观偏好在本浏览器。不会把账号、密码、设备或权限存入浏览器偏好。

默认是授权审批，分开待审批与历史许可；设备、Agent、通知和审计是独立页面。会显示权限边界、有效期、状态、加载/失败/空状态。审批、拒绝、撤销及启停身份/设备都有确认窗口，并在窗口中指出具体目标、能力以及撤销的边界。

## 使用和边界

- 登录仍只输入你在 Cloudflare Worker 面板设置的 `ADMIN_PASSWORD`。未配置时锁定，不提供注册或修改密码。公开根路径仅展示隔离的 Neon Swarm 静态小游戏，管理 UI 默认 /console；可在 Worker 面板设置私有 ADMIN_PATH，不能以此替代密码。旧管理地址不重定向。
- 仅在 LocalStorage 中保存限定的外观偏好，不把管理员 Cookie 或 CSRF 写进 LocalStorage/SessionStorage；继续使用服务端会话与同源请求。设备信任页可手动输入匹配码，也可点「随机生成」得到浏览器安全随机的 24 字符匹配码；点「复制匹配码」后，再继续确认才保存或更换。已保存的码不回显、不持久存入浏览器，不拼入 CLI 命令；待审批身份展示公开指纹，需核对后确认。已批准待领取与已登记设备按状态区分显示。管理页只提供匹配码和指纹确认流程，设备必须从自己的 CLI 发起申请。管理页没有“添加设备”入口或命令生成器，也不签发或兑换旧注册码。已完成登记的设备仍然保留。
- 公开游戏与管理页互相隔离：根页面不运行 JS；游戏 iframe 与子文档 CSP 只允许固定哈希的本地游戏脚本，禁止同源权限、网络、表单、存储与外域资源；直接打开游戏子路径也受同一沙箱限制。不显示管理路径或登录数据。两条静态路径不读取 D1。
- 新界面沿用现有 Worker/D1 接口、设备 CLI 签名申请及 OpenSSH 端策略。预览中的设备、用户、审批均使用测试夹具数据，不会进入生产。
- **权限不因换界面而扩大。** 当前仍只提供已批准的固定 SSH 状态查询；另行批准的 root-status 仍是本机执行器固定 `/usr/bin/id -u` 示范。没有任意远程 shell、无密码 sudo、ADB 或 Cloud Phone 的全部操作授权。

## 构建与 CSP

`npm run build:ui` 使用 Vite 预编译 Vue 模板并树摇 Naive UI 组件，输出本地 JavaScript 和 CSS；官方模板的 UnoCSS 工具样式仅保留该布局实际使用的已生成子集、调色库使用上游固定版本的 colord，再生成 `worker/ui.generated.mjs`。Worker 仅在管理前缀下提供同源的 `/ui.js`、`/ui.css` 和 HTML；没有第三方 CDN、远程字体、外部统计脚本；JavaScript 产物附带 Vite 收集的实际打包依赖许可声明与 vendored Soybean Admin MIT 原文。TypeScript 与调色库由锁文件固定，生产构建不联网加载任何资源。生成产物不提交，每次 GitHub Actions 从锁定版本的依赖构建。普通部署保留原来 ADMIN_PASSWORD Secret，通知设置使用增量数据库迁移，不会重建原有数据。

Naive UI 的 CSS-render 会动态生成 style 元素。为避免弱化 CSP，每次返回 HTML 时 Worker 生成独立的随机 **样式 nonce**；构建工具只对锁定依赖中唯一、已核对的 style 创建辅助函数附加这个 nonce，依赖升级造成结构不匹配则直接构建失败。外观设置写入经过严格 HEX/数值校验的主题参数时，同样只使用当前文档的样式 nonce。script-src 仍为 self，CSP **没有 unsafe-inline 或 unsafe-eval**。API 响应也继续使用原安全头。

## 开发者验证

```sh
npm ci
npm test                            # 先构建 UI，再执行真实 workerd/D1 回归
mkdir -p bin
go build -tags aagfixture -o bin/aag-fixture ./cmd/aag
npx playwright-core install chromium
AAG_E2E_BIN="$PWD/bin/aag-fixture" npm run test:browser
```

也可用 `AAG_BROWSER=/path/to/chromium` 指向本地测试浏览器。`AAG_SCREENSHOTS=/absolute/test/output/path` 可保存仅含合成数据的截图。默认和自定义管理路径的浏览器验收全部连接本地回环 Worker + 各自临时 D1 和一次性密钥，验证公开首页不暴露管理路由，不登录生产域名。禁外部请求、检测 JS/CSP 控制台错误、检查 320px/390px 手机视口不横向溢出、左抽屉遮罩、键盘焦点、自动关闭、桌面折叠和实际深/浅/跟随系统主题、重载持久化。在 CI 中和实际 SSH 容器测试一起运行。

## 后续可扩展，不在本次发布承诺中

要扩展真实维护能力，优先增加有明确名称、参数约束、固定可执行程序及允许路径的设备端动作（读日志、状态、有限的服务重启等）；每个敏感动作采用独立审批、短时限及本地强制限制。交互式 SSH 若加入，需要独立身份隔离、会话终止和审计策略。不要因为使用更漂亮的管理台而把任意命令或 root shell 当作一个普通审批按钮。

## 隔离云端验收（可选）

独立工作流只在 `feature/ui-preview` 分支一次单文件请求 `.preview/request.json`（`{"purpose":"isolated-ui-acceptance"}`）时启用。先通过本地测试，随后使用已配置的 Cloudflare 账户部署凭据创建 `agent-access-gateway-preview-<run>-<attempt>` 的独立 Worker 和 D1，检查真实绑定，使用 runner 私有随机密码做 HTTPS Chromium 验收。整个流程没有生产 D1 ID、生产登录密码、主线部署或公开发布；实际 HTTPS Chromium 也会使用触屏和桌面尺寸测试公开游戏、攻击、连击、掉落、波次、暂停及不透明来源权限边界。测试结束核实删除仅本次创建的预览资源。失败时 always 清理步骤重试，不会自动推广到生产。仅在所有者明确批准这次独立预览部署后才提交请求。

设备管理顶部拆为「待审批」和「已信任」两个标签。匹配码在两标签共用，待审批与已信任等待登记独立分页；已登记设备另有分页。近期已完成、拒绝或过期的设备申请可在待审批页的「信任记录」查看，完整记录仍可从审计查看。自动刷新不会改变当前标签。打开合法 Bark 通知链接后，登录完成再定位待审设备或具体操作请求；无需凭证的 URL 不提供任何批准能力，过期或已处理链接不打开审批弹框。
