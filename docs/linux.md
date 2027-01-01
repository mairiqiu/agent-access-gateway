# Linux 执行端（v0.1：只提供固定的只读状态）
本页只适用于使用标准 OpenSSH 和 systemd `ssh.service` 的 Debian/Ubuntu 测试机。**不要直接在唯一的生产 SSH 入口或未经验证的 NAS 固件上安装。** 项目开发和 CI 均不连接真实家庭设备。本项目的 `agent` 不是个人管理员账号，也不是一个可任意执行命令的 shell。

## 安装前
1. 准备一次性虚拟机/快照、带控制台的恢复方式，保留一个管理员 SSH 会话，不要关。确认机器不存在名为 `agent`、`aag-lookup` 的用户或组；安装器不会接管已有账号。确认没有其他 SSH 服务（其他端口、容器、厂商管理服务）、本机自动登录或其他认证方式能给 Agent 这个身份；旧管理员凭据不能在 Agent 手上。已泄露/已授权的旧入口须由管理员单独处理。
2. 从本项目可信发布渠道取得适合 CPU 的**生产版** Linux 可执行文件、校验和、`install/linux.sh` 与同目录的 `agent-match.conf`；也可从已审核源码自行编译。先核对发布来源，单独的 SHA-256 只能校验文件，不能证明发布者身份。构建标签 `aagfixture` 的文件不用于安装。
推荐单文件方式：先运行 `./aag-linux-amd64 install` 查看计划，不写入。确定是一次性测试机、有独立管理员恢复路径并已核对可信发布 SHA-256 后，才执行 `sudo ./aag-linux-amd64 install --apply --sha256 <可信摘要> --admin <恢复账号>`。它解包内置的同一份安装器，执行完自动清理临时文件。也可用下面的独立脚本。

3. 只看计划（不需要 root，不碰配置）：`bash install/linux.sh plan`。
4. 本机管理员明确同意后，在维护窗口执行以下命令。替换文件路径、可信摘要和**自己的管理员登录名**；管理员名仅用于比较 SSH 有效配置，请不要填 `agent`。

```sh
sudo bash install/linux.sh install \
  --binary ./aag-linux-amd64 \
  --sha256 '<替换为可信发布的64位小写十六进制摘要>' \
  --admin '<自己的恢复账号>'
```

**会改什么：** 新建系统用户、组 `agent` 和 `aag-lookup`；两个空目录由 root 持有；为 helper 安装 `/usr/local/libexec/aag`；创建 `/etc/agent-access-gateway/`、一份只匹配 `User agent` 的 SSH drop-in、以及 root 私有的安装记录。不会把 AI 公钥填入个人账户的 `authorized_keys`；不会打开新端口、修改防火墙、授予 sudo、启用定时器或自动部署云端。若 `/usr/local/libexec` 或 `/var/empty` 原先不存在，会新建空父目录，卸载时不删除可能被其他应用共用的父目录。安装器默认不会复用已有文件或覆盖已有用户。

**如何保护现有会话：** 安装期间专用 `agent` 账户先保持过期停用并使用 `nologin`。仅当 `sshd -t`、`sshd -T -C` 检查（IPv4、IPv6 样例）以及管理员配置对照全部通过，才 reload 标准 ssh.service，再将 `agent` 切换到可供 sshd 执行固定 helper 的 shell。**绝不请求 restart。** 这些离线检查不能代替真实的第二次管理员登录：安装后立即用另一连接实际登录管理员账号，确认正常后再关闭原会话。高级源地址/Host Match、定制 `-f/-o`、厂商策略及多 sshd 实例必须逐条单独审核；无法确认应停止，不要放宽保护去“配通”。检测到不兼容配置时脚本退出并尽量撤回本次变更。

## 登记、批准、登录
首次登记按 CLI 文档执行 sudo /usr/local/libexec/aag register --origin https://你的域名 --device test-device；本机管理员私密输入中心已启用的可重复匹配码，并让主人核对完整指纹、批准信任。待审批时动态查询默认拒绝；完成登记后还需要单独的操作授权。不要把匹配码、设备凭据或实际域名放进源码/issue。新设备仅使用 register；旧的一次性注册码不再接受。配置文件仅 `root:aag-lookup` 可读（目录 `0750`，`device.json` 为 `0640`）；低权限的 `agent` 不能读。

1. Agent 使用自己的密钥向 Worker **发起经签名的申请**。你的控制手机登录管理页、核对 Agent、目标设备、动作和期限并批准。普通 SSH 公钥探测**不会自动触发审批或推送**。
2. 使用标准 SSH，指定专用账户与密钥，**正常核对主机密钥**。下面的 `test-host` 为示例 SSH 主机别名，没有指向任何真实设备。
   ```sh
   ssh -o IdentitiesOnly=yes -o ControlMaster=no -o ControlPath=none -i ~/.ssh/example_agent agent@test-host status
   ```
   SSH 认证会通过 TLS 查询 Worker；出错、证书不可信、未批准、过期、设备或身份不匹配均不应放行。会话数据直接到 SSH 目标，不经过 Workers。v0.1 只接受固定的 `status`（或空命令）；无交互终端、通用 shell、SFTP、端口转发、X11、agent forwarding。**没有“先批准登录就自动有 root”**。
3. 单独的 `root-status` 动作是审计演示，不接受自由命令或参数：仍需单独批准，由本机管理员显式执行 `/usr/local/libexec/aag execute-one` 消费有效的一次性许可。没有安装任何常驻 root 服务。
4. 在管理页撤销后，重新建立 SSH 连接确认被拒绝。短时授权只作用于**新 SSH 认证**，不主动终止已经建立的连接；OpenSSH ControlMaster 可复用旧连接而不重新查授权。示例禁用了连接复用，服务端不开放交互 shell/转发；若要求每次动作重新验票或切断已建连接，应在每次操作入口另加校验，而**不能**仅依赖 AuthorizedKeysCommand。服务器配置变更/网络中断也不会倒推撤销已经完成的操作。

## 核验与回退
```sh
sudo bash install/linux.sh verify --admin '<自己的恢复账号>'
# 在审批中心先撤销设备；保持管理员恢复会话。明确要卸载时：
sudo bash install/linux.sh uninstall --admin '<自己的恢复账号>'
```
卸载只处理本安装器记录且未被篡改的文件/身份，先禁止新 Agent 登录；若有活跃进程，停下来让管理员核实、结束并重试。卸载不删除个人 `authorized_keys` 或 home 数据。**剩余设备凭据默认保留为 root 私有，不等于远端已撤销；** 请在审批页撤销该设备、停用自行额外设置的定时器并依照自己的备份政策处理凭据。卸载后同样要另开会话验证管理员登录。如果中途机器断电、进程被杀、安装记录/UID 变化或卸载过程中 `sshd -t/reload` 异常，应使用控制台核验，不要强行删除限制装置或执行递归清理。首次试装先用快照。

## 开发者验证（不操作本机 SSH）
- `bash scripts/sshd-test-config.sh`：生成临时主机密钥，实际调用 OpenSSH `sshd -t/-T`，比较三种源地址下的 Agent 策略和管理员有效配置。**不启动 sshd、不创建主机用户**。
- `bash scripts/sshd-test-docker.sh /absolute/path/to/production-aag`：需要**本地** Docker Engine。构建阶段从 Debian 安装测试依赖，运行阶段容器 `--network none` 只用 loopback，无主机端口映射，不挂 Docker socket；脚本和待测二进制只读挂载。临时容器内生成临时密钥/TLS 证书，跑真实 ssh/sshd、真实 UID 分离和生产版 Go helper，对照批准、拒绝、错误密钥、撤销、授权服务断线、禁止其他命令、回滚与卸载。只有测试 TLS 授权接口和 systemd 控制命令采用夹具，reload 向实际测试 sshd 发 HUP。它不代表真实 NAS 或生产 Workers 已验证。

OpenSSH 选项依据：[sshd_config(5)](https://man.openbsd.org/sshd_config#AuthorizedKeysCommand)、[sshd(8) 公钥选项](https://man.openbsd.org/sshd#AUTHORIZED_KEYS_FILE_FORMAT)。

如需升级已安装的旧版本，现有安装记录对二进制和配置做哈希检查，不要直接覆盖受管理二进制或手工放宽 SSH 限制；本版先验证全新测试机的安装和登记。卸载前应主动结束正在等待的 register 命令；卸载保留 root 私有凭据/待配对文件供所有者确认处理，并在中心停用对应身份。
