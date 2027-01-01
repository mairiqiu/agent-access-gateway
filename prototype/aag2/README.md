# AAG 2.0 隔离原型（实验分支）

这是独立实验，不安装到 NAS/VPS、不部署 Worker、不覆盖 v0.2。目标是验证
真正的 Linux 执行边界，不把控制面继续当成 SSH/文件流量中继。

## 数据路径与控制路径

```mermaid
flowchart LR
 A[Agent 普通 SSH 客户端] -->|标准 SSH: fixture| S[普通账户 / 按公钥强制命令]
 S -->|fixture Unix socket| E[本地 Go daemon]
 E <-->|HTTPS 签名许可 / nonce / 撤销| C[授权中心 API / Store]
 C -->|后续适配| W[Workers + D1 / 其他实现]
 E -->|OCI / 嵌入的 crun| X[每个身份独立工作区 / 无宿主网络]
 H[主人批准的指定目录] -->|非递归 bind / ro 或 rw / 限时| X
 E -->|整个会话 cgroup kill| X
```

**这轮实现的是本地执行边界与可移植 HTTPS 合同。** fixture 控制中心使用内存
LeaseStore、随机签名密钥与独立 TLS 证书；不使用生产账户、域名或密钥。
接口通过 Checker/LeaseStore 抽象；Worker/D1 是将来的一个 adapter，不是
运行时依赖。Token 绑定 ID、Agent、设备、工作区、路径、模式、过期时间、每次
查询的随机 nonce，必须实时验证，失败即拒绝。

### 实际原型命令

```bash
# 仅 Ubuntu AMD64 一次性测试虚拟机，绝不要直接在现有 NAS/VPS 执行。
sudo apt-get update
bash scripts/fetch-assets.sh
go test ./...
go vet ./...
CGO_ENABLED=0 go build -trimpath -o aag ./cmd/aag2
./aag doctor
./aag install --dry-run
./aag uninstall --dry-run
sudo env AAG2_DISPOSABLE_FIXTURE=1 ./aag demo --fixture
# 若一次性 VM 已有 sshd 和普通测试用户：
sudo env AAG2_DISPOSABLE_FIXTURE=1 AAG2_SSH_FIXTURE=1 ./aag demo --fixture
```

单 Go ELF 嵌入已验签、固定 SHA-256 的静态 crun 1.32 和静态 BusyBox。
运行时不需要系统 Docker、Podman、crun 或 BusyBox。测试构建仍需要 Go、静态 C 编译器（仅 FD 检测程序）、
GPG 和来自签名 APT 源的 BusyBox；见 LICENSES.md（不发布内嵌二进制）。

### 硬隔离与撤销设计

- 只有成功通过有效签名与 nonce 的许可才启动 workload；用户命令不在宿主执行。
- PID/mount/user/network/IPC/UTS/cgroup namespaces、空 capabilities、
  no-new-privileges、只读 rootfs、最小 shell、无宿主 Docker socket、
  无宿主 HOME/SSH 凭据、隔离 network namespace、进程数与内存限制、
  seccomp 禁用高危系统调用和嵌套 namespace 创建。
- 每身份持久工作区；挂载的来源限定 root 管理的 fixture 根目录。
  openat2 以 BENEATH/NO_SYMLINKS/NO_MAGICLINKS/NO_XDEV 打开来源，
  拒绝已有子挂载。在私有 mount namespace 用持有的描述符进行非递归
  bind，并关闭描述符；之后 crun 只能看见稳定的 staging mount。
- 目录批准明确 ro/rw，只有该目录作为数据路径挂入。禁止热挂载变更：
  已经打开的文件描述符不能仅靠卸载撤销。变更或撤销时先结束
  整个 cgroup、核实无存活进程，然后可启动持久工作区的新会话。
- 每次请求实时校验许可，200ms 检查周期与 700ms 请求超时；
  过期、拒绝、签名不符、控制面断开时终止整个专属 cgroup。
  不是瞬时撤销保证，也不能撤回已读/已写的数据。
- 原子 CLONE_INTO_CGROUP 使 runtime 从最开始便进入自己独立的 launcher
  cgroup；guest 在同一个 outer cgroup 下。撤销写入该组 cgroup.kill，
  而不是靠命令字符串或只杀 SSH 主进程。必须验证 cgroup.events
  populated=0；无全局 cgroup 操作。
- 测试仅能在显式开启 root fixture 的一次性 Linux VM 中运行。
  **依赖 cgroup v2 和 cgroup.kill；当前 NAS Linux 5.10 未验证，不能部署。
  cgroup.kill 较早内核可能不具备；需设计并验收可靠的 5.10 兼容撤销机制。**

### 附加 fixture（仍不是生产安装）

额外的单次特权操作使用不同签名域和原子消费接口，只支持
`fixture-stat / host-private-marker`，先核验和消费，再查询测试文件 mode，
不读内容，不允许传命令或任意路径；重复消费拒绝。

SSH fixture 启动独立 loopback sshd、两把临时公钥与 per-key forced command，
用一次性 VM **既有**普通用户进入 Go `aag daemon --fixture` 的 Unix socket，
再启动真实 OCI 工作区。在私有 mount namespace 的临时 /run 内准备 sshd 所需目录，不会建立真实账户、改全局 SSH、重启 SSH 或 systemd。
IPC 用 SO_PEERCRED 核验该普通传输 UID，Agent 名取自 root 管理的强制命令。
此测试只证明标准 SSH 数据路径，不宣称同一 UID 的生产身份隔离已经完成；
生产必须加入每个会话的可验证密钥绑定、专用低权限账号、禁止宿主 shell、
连续/并发会话与交互式 TTY 支持。临时公钥清单只存在测试目录，
最终产品的公钥仍应由中心授权查询，不写用户 authorized_keys。

### 当前不包含的功能（不能当成成品）

实际 systemd 生命周期、生产 OpenSSH 认证映射、真实设备登记、
生产 daemon IPC 认证、目录 grant 管理 UI、真实 Worker adapter、权限持久化、
通用 shell/工具包、网络策略以及通用受控 root 操作执行器还未接入。install/uninstall
只输出干跑计划，不创建用户、不修改 systemd/SSH。不要把 fixture 的
HTTPS API 或固定映射 UID 池部署到实际机器。必须继续完成：
每身份专属 host UID/安全映射池、root 进程生命周期和 watchdog、重启残留
recovery、失败故障注入、并发 grant/撤销、Red Team 安全评估、文件硬链接与
已授权内容的数据泄漏边界（用户授权目录内容本身也应经过审查），再考虑
真实系统安装。对宿主路径的这个原型只允许自己创建的目录，不支持任意
生产文件路径。

### 验收期望

一次性 VM 中实际调用 OCI runtime：未授权会话拒绝；无目录许可时读不到
宿主文件，UID 1000、没有宿主连接/继承文件描述符；两个身份工作区分离；
RO 写入失败、RW 只改指定目录；符号链接和子挂载拒绝；保持打开的文件
描述符时撤销会结束整组进程；重新进入时无旧目录许可、工作区仍存在；
到期与控制面断线同样终止会话。CI 日志中必须真的看到这些 PASS 才算通过。

实际测试结果见 [VALIDATION.md](VALIDATION.md)。
