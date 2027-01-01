# v1 接口与状态

所有请求使用 HTTPS 与 JSON。Agent 名称、设备名称限 1–48 位小写字母、数字和短横线，首字符字母。真实设备只能访问自身；Web UI 管理是另一身份。不带跨域 CORS 许可。请求体最大 4 KiB，按失败处理异常/不可达。

| POST | 谁 | 输入 / 返回 |
|---|---|---|
| /api/challenge | 请求方 | {agent,device,action} → {id,message,exp}；90 秒、无数据库写入 |
| /api/request | 已登记身份 | {id,signature}；Ed25519 对 UTF-8 的 message 签名，标准 Base64。完整规范见下 |
| /api/pair/request | 新设备 | {device,proof,os,arch,code}；正确匹配码只创建待审批；返回 {id,device,state,expires}，不返回设备凭据 |
| /api/pair/poll | 持有配对 proof 的设备 | {id,proof}；仅当前通过批准、成功领取且未停用的设备在回执窗口内返回 credential |
| /api/enroll | 旧版手动兼容 | {device,token,credential}；设备本地生成 32 随机字节的凭据，base64url 无填充。首次必须使用有效注册码，完全相同的重试幂等，不得换凭据 |
| /api/lookup | 设备 Bearer | {device,key}，key 为 OpenSSH Ed25519 公钥的 Base64 wire blob，返回 {allowed}；不能发申请 |
| /api/consume | 设备 Bearer | {device,action:"root-status"}；返回 {id} 或空 204，一笔许可只能领取一次 |
| /api/result | 设备 Bearer | {device,id,success}；只上报布尔结果，不发送命令输出 |

管理认证与设备 Bearer 完全分离。下列浏览器专用路由均相对于管理路径（默认 /console，例如 /console/auth/login；若设置合法 ADMIN_PATH 则替换前缀）。根网址、旧的无前缀接口不暴露登录状态；Go 设备与请求者的 /api/* 协议不变：
- GET /auth/status 返回 `{configured,authenticated,csrf?}`；仅会话有效时返回 CSRF 值。缺少合格的 `ADMIN_PASSWORD` Worker Secret 时锁定，无注册或初始化接口。
- POST /auth/login 输入 `{password}`，必须同源且密码匹配 Worker Secret，返回 `{ok:true,csrf}` 和 12h `__Host-aag` HttpOnly/Secure/SameSite=Strict Cookie。首次成功登录原子生成内部独立随机 key；D1 不保存所选密码。浏览器刷新可通过 status 恢复会话。
- POST /auth/logout 撤销当前会话；POST /auth/logout-all 撤销全部管理员会话。需 Cookie、同源 Origin 头和 `X-AAG-CSRF` 等于当前会话 CSRF 值。所有管理 POST 同样要求三者；管理 GET 只接受有效 Cookie。服务端只存会话摘要和私有代际标签，新密码对应的标签与旧会话不符，切勿复用旧密码。
- 登录限制：每来源 IPv4 / IPv6 /64 的 15 分钟固定窗口内最多 5 次尝试，成功则重置。并发原子占位，超限 429 加剩余秒数 Retry-After，不延长窗口、不全站锁定；仅采信 Cloudflare 边缘的 CF-Connecting-IP。失败与达到限流的告警分别每 15 分钟最多一条匿名审计，不记录原密码、原始 IP 或管理路径。

GET /admin/state 返回最近请求、设备、公钥和审计；POST /admin/agent、/admin/device、/admin/enable、/admin/decision 分别负责登记、注册、停用及批准/拒绝/撤销。前端为可读实例。新增 /admin/pair-settings（设置或关闭匹配码）、/admin/pair-decision（allow/deny/revoke）、/admin/device-remove（明确永久移除停用设备）。GET /admin/state 支持 devicePage、pairPage 分页，每页100条，返回 counts、limits 和 pairing 的公开配置状态；不返回匹配码/摘要/配对 proof/设备凭据。所有写操作仍由管理会话与 CSRF 保护。

签名消息完全等于 JavaScript `JSON.stringify(["aag/1", origin, id, agent, device, action, exp])`。请求者必须独立校验 origin、设备、身份、动作和有效期，不为任意服务端文本签名。使用独立 Agent 密钥，不使用个人日常密钥。挑战为服务端 HMAC 认证的无状态随机令牌；完整性/签名使用现有 Web Crypto 和 Go 库，不实现密码算法。

申请经过 pending → allowed / denied / revoked；旧挑战重放不能复活已拒绝许可。同一身份/设备/动作只保留一个待批请求，15 秒内不重复创建。待批 5 分钟，登录批准后 5 分钟、单次特权批准后 60 秒。特权还要绑定同一个**仍有效的父登录许可**；领取后即 consumed，执行失败也不退回，需新申请。掉电可能“已领取、结果未知”，不追求不可实现的恰好一次外部执行，也不自动重跑。停用设备或 Agent 会撤销已发许可，再启用不会复活。登录查询每次读主数据库，不依赖 KV 或边缘缓存。

审计记录身份注册/开关、申请、决定、一次性领取与结果。**SSH 登录成功/失败以目标机 sshd 日志为准**，不能把批准记录当登录记录。大量未认证 SSH 探针不写入 D1；生产应配置来源限速。审计长期保留由管理员按需求归档，v0.1 不含自动清除，界面只展示最近 100 条。

## 可重复匹配码与设备信任登记（v0.2）

主人在管理页启用自己的长匹配码（默认关闭，和 ADMIN_PASSWORD 独立），中心只存随机盐、域分离的 HMAC 验证值及代际编号，不存明文。更换或关闭立即撤销尚未登记的申请，既有设备及操作授权不受影响。错误码不会写入设备或待审批行。新申请固定15分钟窗每来源 IPv4/IPv6 /64 至多5次、全中心至多20次（仅限新配对，不影响已有设备或管理员登录），错误匹配也扣次数；并发原子限流、429 Retry-After，无原始 IP 或明文记录。

目标本机只在 root 私有文件内保存配对 proof，其32字节为8字节大端 Unix 秒和24字节密码学随机数，base64url 无填充。新申请仅在本地时间前600秒到未来60秒的窗口内可创建；公开指纹 ID 为 SHA256 hex("aag/device-pair/1" + NUL + origin + NUL + proof)。主人必须独立核对 CLI 展示的完整 SHA256 指纹及目标名称，OS/架构只是设备自报。相同 proof 的请求幂等，不改变时间或排序；错误 scope 不得覆盖。所有 HTTP 使用原来的严格 TLS 与相同 origin。

Pending 10分钟，正确码不授予信任。主人明确批准后再提供10分钟领取窗口；设备必须证明持有原 proof，中心才原子创建该设备并导出与 origin、随机登记实例、身份、proof 分离绑定的独立 bearer（只存 SHA256）。同一回执窗口的断网重试仅返回同一凭据，不签发新凭据；窗口过期后不能再取回。错误 proof、已拒/撤销/被替换/冲突/超时均不得领取。即使登记成功，仍无任何 SSH 操作授权，须另外按现有签名申请流程批准。单个设备名称不允许覆盖已存在身份，也不允许两个同时批准的同名未领取身份。

未审批数量的默认100可配置 PENDING_DEVICE_LIMIT；新有效请求与删除最旧未审批记录原子执行 FIFO（同秒按插入顺序），不影响已批准等待领取或已登记设备。短时淘汰墓碑使旧指纹不能批准、重试或领取；proof 的提交时间窗确保墓碑结束清理后旧申请也不能复活。停用的已登记设备只能由主人显式移除；同时删除终态操作许可，审计按既定保留规则独立保存。
