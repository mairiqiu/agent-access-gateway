# v1 接口与状态

所有请求使用 HTTPS 与 JSON。Agent 名称、设备名称限 1–48 位小写字母、数字和短横线，首字符字母。真实设备只能访问自身；Web UI 管理是另一身份。不带跨域 CORS 许可。请求体最大 4 KiB，按失败处理异常/不可达。

| POST | 谁 | 输入 / 返回 |
|---|---|---|
| /api/challenge | 请求方 | {agent,device,action} → {id,message,exp}；90 秒、无数据库写入 |
| /api/request | 已登记身份 | {id,signature}；Ed25519 对 UTF-8 的 message 签名，标准 Base64。完整规范见下 |
| /api/enroll | 待注册设备 | {device,token,credential}；设备本地生成 32 随机字节的凭据，base64url 无填充。首次必须使用有效注册码，完全相同的重试幂等，不得换凭据 |
| /api/lookup | 设备 Bearer | {device,key}，key 为 OpenSSH Ed25519 公钥的 Base64 wire blob，返回 {allowed}；不能发申请 |
| /api/consume | 设备 Bearer | {device,action:"root-status"}；返回 {id} 或空 204，一笔许可只能领取一次 |
| /api/result | 设备 Bearer | {device,id,success}；只上报布尔结果，不发送命令输出 |

管理认证与设备 Bearer 完全分离。下列浏览器专用路由均相对于管理路径（默认 /console，例如 /console/auth/login；若设置合法 ADMIN_PATH 则替换前缀）。根网址、旧的无前缀接口不暴露登录状态；Go 设备与请求者的 /api/* 协议不变：
- GET /auth/status 返回 `{configured,authenticated,csrf?}`；仅会话有效时返回 CSRF 值。缺少合格的 `ADMIN_PASSWORD` Worker Secret 时锁定，无注册或初始化接口。
- POST /auth/login 输入 `{password}`，必须同源且密码匹配 Worker Secret，返回 `{ok:true,csrf}` 和 12h `__Host-aag` HttpOnly/Secure/SameSite=Strict Cookie。首次成功登录原子生成内部独立随机 key；D1 不保存所选密码。浏览器刷新可通过 status 恢复会话。
- POST /auth/logout 撤销当前会话；POST /auth/logout-all 撤销全部管理员会话。需 Cookie、同源 Origin 头和 `X-AAG-CSRF` 等于当前会话 CSRF 值。所有管理 POST 同样要求三者；管理 GET 只接受有效 Cookie。服务端只存会话摘要和私有代际标签，新密码对应的标签与旧会话不符，切勿复用旧密码。
- 登录限制：每来源 IPv4 / IPv6 /64 的 15 分钟固定窗口内最多 5 次尝试，成功则重置。并发原子占位，超限 429 加剩余秒数 Retry-After，不延长窗口、不全站锁定；仅采信 Cloudflare 边缘的 CF-Connecting-IP。失败与达到限流的告警分别每 15 分钟最多一条匿名审计，不记录原密码、原始 IP 或管理路径。

GET /admin/state 返回最近请求、设备、公钥和审计；POST /admin/agent、/admin/device、/admin/enable、/admin/decision 分别负责登记、注册、停用及批准/拒绝/撤销。前端为可读实例。注册令牌不进入 URL/审计。

签名消息完全等于 JavaScript `JSON.stringify(["aag/1", origin, id, agent, device, action, exp])`。请求者必须独立校验 origin、设备、身份、动作和有效期，不为任意服务端文本签名。使用独立 Agent 密钥，不使用个人日常密钥。挑战为服务端 HMAC 认证的无状态随机令牌；完整性/签名使用现有 Web Crypto 和 Go 库，不实现密码算法。

申请经过 pending → allowed / denied / revoked；旧挑战重放不能复活已拒绝许可。同一身份/设备/动作只保留一个待批请求，15 秒内不重复创建。待批 5 分钟，登录批准后 5 分钟、单次特权批准后 60 秒。特权还要绑定同一个**仍有效的父登录许可**；领取后即 consumed，执行失败也不退回，需新申请。掉电可能“已领取、结果未知”，不追求不可实现的恰好一次外部执行，也不自动重跑。停用设备或 Agent 会撤销已发许可，再启用不会复活。登录查询每次读主数据库，不依赖 KV 或边缘缓存。

审计记录身份注册/开关、申请、决定、一次性领取与结果。**SSH 登录成功/失败以目标机 sshd 日志为准**，不能把批准记录当登录记录。大量未认证 SSH 探针不写入 D1；生产应配置来源限速。审计长期保留由管理员按需求归档，v0.1 不含自动清除，界面只展示最近 100 条。
