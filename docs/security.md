# 权限边界 / 上线前检查

**允许的事。** Agent 的私钥始终留在自己的发起端；公钥登记不等于可登录。在具体设备上得到限时批准，才能进入名为 agent 的受限入口。管理员仍保留独立管理路径。在 v0.1 中，入口只执行立即返回的固定状态命令，不提供交互终端、脚本、转发、文件传输或通用管理。Worker 不获取 SSH 会话内容。特权动作仅演示系统身份验证，不会改变主机：需要另一个有时限的许可，且必须由目标本机管理员显式运行执行器；无常驻 root 代理，无赋予 agent 的 sudoers 规则。

**不保证的事。** OpenSSH 公钥查询发生在新身份验证时，不是每次 SSH channel 打开时。撤销或 Worker 故障会拒绝新的身份验证，但不能终止已有 SSH TCP 连接、ControlMaster 或已执行的工作；即使禁用了转发，旧连接仍可能重新发起受限的状态命令。一次性特权动作始终另行在线核验。没有通用会话强杀、终端录像或绝对即时撤回承诺。权限控制仅覆盖本入口；在消除个人管理员密钥、免密 sudo、docker 组等旧通路之前，不能宣称所有 Agent 权限均受控。先验证替代路径，**不要删除最后一个管理员救援入口**。

**保护的东西。** 所有机器用单独的设备凭据；D1 只存凭据/注册令牌摘要。专属管理员令牌可批准操作，泄露可导致越权；不应作为 SSH 私钥用途使用。不要让 Agent 接触管理员令牌、控制面部署凭据或设备身份文件。Worker 的部署者和 D1 数据库管理员属于信任根。多名 AI 共享一个 Linux UID 时不具有 OS 级彼此隔离；若以后加入真实 shell，应每个身份使用不同 UID/容器，重新设计跨会话隔离、有效期及强制终止。认证中心默认拒绝，认证中心失联时执行业务任务不可用；不能以“离线先批”为降级方案。

**部署前。** 用一台无个人数据的测试设备验收；核实 SSH Host Key；公开端点配置速率限制和配额告警；日志不记录令牌、签名、真实命令/输出。关闭 SSH ControlMaster 验收撤销。手机测试批准/拒绝后查审计与目标 sshd 日志。Bark 仅通知，不在通知里发送授权令牌或审批快捷按钮。v0.1 未经过第三方安全审计、压力测试或你实际 NAS 固件验证。

参考：[OpenSSH sshd_config](https://man.openbsd.org/sshd_config) · [D1 数据库绑定](https://developers.cloudflare.com/d1/worker-api/d1-database/) · [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) · [GitHub Actions 部署 Workers](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)。
