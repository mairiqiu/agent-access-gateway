# AAG 命令参考 · v0.2.0

一个 Go 程序、两种角色：**请求方**用 `request` 证明“我持有注册的 Agent 私钥”，**设备方**用 `lookup` 核对“主人是否授权这把公钥登录此设备”。不需要把每个 Agent 的公钥写入 NAS/VPS 的个人 `authorized_keys`。本版不转发网络流量，不开放任意 shell。

## 在 Agent 云电脑上

1. 为每个 Agent 准备**独立**的 Ed25519 身份。已有专用身份可复用，不要覆盖原文件或使用个人管理员私钥。以下示例将创建新文件；建议设置口令：

   ~~~sh
   ssh-keygen -t ed25519 -f ~/.ssh/aag-demo -C aag-demo
   ~~~

2. 主人在授权中心登记 Agent ID（如 `demo`）和 **`.pub` 公钥**。私钥永远不传给授权中心。示例 ID 只能以小写字母开头，随后允许小写字母、数字、短横线，总长最多 48。
3. 如有 Linux/macOS ssh-agent，用 `ssh-add ~/.ssh/aag-demo` 在本机解锁，再发请求（替换示例域名和设备 ID）：

   ~~~sh
   aag request --origin https://approval.example.org --agent demo --device test-vps --action login --identity ~/.ssh/aag-demo.pub
   ~~~

   指定 `.pub` 时仅走已有的 OpenSSH Unix socket（`SSH_AUTH_SOCK`），校验返回签名与所选公钥相符。它**不会**要求 ssh-agent 转发。没有 Unix socket 时，当前版可以读取权限合适的**独立、无口令**的 OpenSSH Ed25519 私钥；传 `--identity <私钥路径>`。不要为了测试去掉已有密钥的口令。Windows 支持读取本地专用私钥；暂不支持 Windows OpenSSH agent 命名管道，对 Windows 私钥文件需自行限制 NTFS ACL。
4. 返回 `pending` 仅表示提交成功。等主人在控制手机点击“允许”后，用标准 OpenSSH **直连**目标，不连 Workers。首次应通过可信渠道核对 SSH 主机公钥指纹；不要关闭主机校验。

   ~~~sh
   ssh -o IdentitiesOnly=yes -i ~/.ssh/aag-demo agent@YOUR_DEVICE status
   ~~~

   成功返回 `agent-access-gateway: approved read-only status` 与系统类型/架构；不读取主机名称或用户数据。本版仅演示固定 `status`；SSH shell、写文件、转发、任意命令均不是本版功能。Agent 先用私钥签具体申请，之后 SSH 客户端再证明持有同一把私钥。尝试用一串别人的公钥登录，不会触发审批通知。

## 在 Linux 目标机上

先阅读仓库安装说明并在临时 VM 演练，保留你原有的独立管理员登录/控制台。安装器负责创建低权限的 `agent`、查询用户/组 `aag-lookup` 和安全目录；不带 `--apply` 的安装入口只显示计划。

- **单个可执行文件即可安装**：发布包内已内置审阅过的脚本与 SSH 策略。先运行 `./aag-linux-amd64 install` 查看计划（非 root 可执行，不创建用户或写配置）；换成与你的 CPU 匹配的文件名。先用系统 SHA-256 工具与从可信渠道取得的摘要核对，确认文件来源后再提升权限。不要把“程序自报摘要”当可信来源。
- 在一次性 Linux 测试机准备好第二条管理员会话/控制台后，本机管理员才执行 `sudo ./aag-linux-amd64 install --apply --sha256 <可信的64位小写摘要> --admin <你的独立恢复账号>`。CLI 复制并再次校验正在运行的二进制，使用固定 `/bin/bash` 与干净环境，只从私有临时目录读内嵌文件；不在线下载脚本、不自动提权。非 Linux 端只运行请求客户端，不安装主机集成；原仓库脚本核验与卸载入口仍可用。
- **登记设备（推荐）**：首先在中心「设备信任」页设置并启用自己的可重复匹配码（16–128 个字符、UTF-8 不超过256字节），然后在目标 Linux 由本机管理员执行：

  ~~~sh
  sudo /usr/local/libexec/aag register --origin https://approval.example.org --device test-vps
  ~~~

  按隐藏提示输入匹配码。该码只用于提交新设备申请，绝不直接取得身份或 SSH 权限；不要放进 URL、参数、聊天或日志。CLI 显示授权中心、建议的设备名及完整 SHA256 指纹；在中心核对本机指纹后点信任。默认等待10分钟，每3秒查询；批准后在设备本机原子写入专属凭据。未批准/拒绝/过期均不能执行后续操作。断网或等待超时后重跑同一命令复用私有申请身份；已存在申请不再要求匹配码。可附加 --wait=0 只提交/查询一次，或 --wait=5m（最多30分钟），用于稍后再运行。自动化可将匹配码通过安全 stdin 交给 --code-stdin，但不接受明文命令行参数。

  未登记时的本地私有 proof 文件仅 root 可读（device.json.pending，0600）。若确实要取消本机这次待配对身份，可用相同 origin 和 device 执行 --cancel-pending；它只删除本地待配对文件，不触碰有效设备凭据，不会撤销服务器已出现的申请，主人应拒绝/撤销或等它过期。指纹时间窗已过的未提交申请会重新生成新指纹再申请，不会复用旧审批。

- **旧设备兼容方式（非默认）**：原有 aag enroll --origin ... --device ... 仍可通过管理员明确创建的10分钟一次性注册码使用；新设备建议使用上述 register。不能和进行中的本机 register 同时混用。已有正常 device.json 的同一设备不会被 register 自动替换。确需忘记旧身份并在同一台设备重新登记时，先由主人在中心停用/移除旧设备，再由该设备管理员将固定路径 /etc/agent-access-gateway/device.json 移入 root 独占的安全备份位置（保留0600/0640权限），确认不存在活跃配对，重新运行 register；不要覆盖活动凭据或共享备份。
- 配置路径：`/etc/agent-access-gateway/device.json`，只能为 `root:aag-lookup` 0640。设备目录是 root 所有、非 root 不能修改；查询身份可读，Agent 登录身份不可读。向外只发 TLS，校验证书和主机名，失败即拒绝，不跟随重定向。生产程序不接收参数/环境变量来覆盖此路径、禁用 TLS 或指向外部 HTTP。
- **独立受控提权示例**：先有有效的同设备登录许可，再由 Agent 提交 `--action root-status` 的单独申请。主人在控制手机批准后，**设备本地管理员**运行 `sudo /usr/local/libexec/aag execute-one`；不把 sudo 交给 Agent，不替 Agent 保存 root 密码。唯一支持的操作是固定 `/usr/bin/id -u`，仅验证返回值是否为 0，回传结果布尔值，不上传 stdout。消费成功即失效，执行失败或结果上报失败也不自动尝试重做。管理服务无法连接时不会执行。无已批准操作则显示 `no approved action`。
- `lookup` 由 sshd 的 `AuthorizedKeysCommand` 调用。请勿将 `agent` 加入 `sudo`、`docker` 或 `aag-lookup` 组；保留独立的人工应急管理员。

## 本地构建和验证

使用 Go 1.24.10 或更高的兼容版本，以下均在仓库根目录：

~~~sh
go mod verify
go test ./...
go test -tags aagfixture ./...
go vet ./...
go build -trimpath -o aag ./cmd/aag
./aag version
~~~

`aagfixture` **只能用于测试**。这个构建允许临时配置文件和仅回环 IP 的明文 HTTP；发布包不使用它，不要将其安装到系统。生产版本使用系统的可信 CA，不提供跳过证书检查的开关。

## 错误如何判断？

| 结果 | 含义与下一步 |
|---|---|
| `pending` | 等主人批准，不要频繁反复申请。 |
| `HTTP 409` | 可能已有待审请求或请求太频繁；申请提权时还需要有效登录许可。看管理页的审批状态。 |
| `HTTP 403` | 可能是错误/未启用匹配码、已撤销身份、过期注册码、签名不匹配、设备注册问题；到管理页核对身份/目标。 |
| `Permission denied (publickey)` | 检查目标 Linux 账户是否 `agent`，设备 ID/Agent 公钥是否匹配，许可是否已批准或过期。 |
| `authorization center unreachable or TLS validation failed` | 检查 HTTPS 域名、网络、时间与证书；不要改成跳过校验。 |
| `action consumed; result report failed` | 可能已经执行；查看本机记录。不要自动重跑或把缺少回执当成未执行。 |
