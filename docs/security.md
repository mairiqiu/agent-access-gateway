# 权限边界 / 上线前检查

**允许的事。** Agent 的私钥始终留在自己的发起端；公钥登记不等于可登录。在具体设备上得到限时批准，才能进入名为 agent 的受限入口。管理员仍保留独立管理路径。在 v0.1 中，入口只执行立即返回的固定状态命令，不提供交互终端、脚本、转发、文件传输或通用管理。Worker 不获取 SSH 会话内容。特权动作仅演示系统身份验证，不会改变主机：需要另一个有时限的许可，且必须由目标本机管理员显式运行执行器；无常驻 root 代理，无赋予 agent 的 sudoers 规则。

**不保证的事。** OpenSSH 公钥查询发生在新身份验证时，不是每次 SSH channel 打开时。撤销或 Worker 故障会拒绝新的身份验证，但不能终止已有 SSH TCP 连接、ControlMaster 或已执行的工作；即使禁用了转发，旧连接仍可能重新发起受限的状态命令。一次性特权动作始终另行在线核验。没有通用会话强杀、终端录像或绝对即时撤回承诺。权限控制仅覆盖本入口；在消除个人管理员密钥、免密 sudo、docker 组等旧通路之前，不能宣称所有 Agent 权限均受控。先验证替代路径，**不要删除最后一个管理员救援入口**。

**保护的东西。** 所有机器用单独的设备凭据；D1 只存凭据/注册令牌摘要。管理密码仅由主人保存在自己的 Cloudflare Worker Secret `ADMIN_PASSWORD`。应用不提供注册、初始化码、找回或账号创建入口；没有符合要求的 Secret 就锁定。服务端用固定长度的密码摘要做常量时间比较，不写入明文或普通密码摘要。登录成功后自动生成独立随机签名 key/会话 key，储于 D1；每个会话只存随机令牌的摘要和服务端 HMAC 代际标签，标签不会发送给浏览器。密码变更后，新版本服务拒绝旧代际会话，旧会话被访问时删除；下一次成功登录清除所有不匹配的旧代际。请不要复用旧密码。真实 Worker 和 D1 管理员属于信任根，勿把完整 D1 备份公开。密码最少 16 字符，推荐随机长密码。会话 Cookie 限制、同源 Origin+CSRF 校验、12 小时固定有效期及服务端退出撤销保持不变，登录有原子每来源 IPv4 / IPv6 /64 的 15 分钟 5 次失败限制，成功重置；429 Retry-After 返回剩余窗口，拒绝重试不延时，不设置全站锁定。管理地址默认 /console 或可由 ADMIN_PATH Secret 设定；根页面不泄露管理入口，旧接口不再可用。隐藏路径不是认证凭据；针对分布式请求推荐额外 Cloudflare 边缘限速。不要让 Agent 接触主人登录凭据、控制面部署凭据或设备身份文件。Worker 的部署者和 D1 数据库管理员属于信任根。多名 AI 共享一个 Linux UID 时不具有 OS 级彼此隔离；若以后加入真实 shell，应每个身份使用不同 UID/容器，重新设计跨会话隔离、有效期及强制终止。认证中心默认拒绝，认证中心失联时执行业务任务不可用；不能以“离线先批”为降级方案。

**部署前。** 用一台无个人数据的测试设备验收；核实 SSH Host Key；公开端点配置速率限制和配额告警；日志不记录令牌、签名、真实命令/输出。关闭 SSH ControlMaster 验收撤销。手机测试批准/拒绝后查审计与目标 sshd 日志。Bark 仅通知，不在通知里发送授权令牌或审批快捷按钮。v0.1 未经过第三方安全审计、压力测试或你实际 NAS 固件验证。

参考：[OpenSSH sshd_config](https://man.openbsd.org/sshd_config) · [D1 数据库绑定](https://developers.cloudflare.com/d1/worker-api/d1-database/) · [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) · [GitHub Actions 部署 Workers](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)。
