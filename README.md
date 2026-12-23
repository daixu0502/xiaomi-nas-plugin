# 小米 NAS 插件与工具

八个插件共用根目录的 `manage.sh` 安装、更新和卸载；另提供独立的 SSH、Docker 维护脚本。

## 选择插件

| 插件 | 可以做什么 | 插件 ID |
| --- | --- | --- |
| [Docker 管理](plugins/dockermanager/README.md) | 管理容器、镜像、网络和日志 | `dockermanager` |
| [Mihomo](plugins/mihomo/README.md) | 导入订阅、切换节点、管理代理 | `mihomo` |
| [定时任务](plugins/taskcenter/README.md) | 定时开关容器、执行脚本和开机任务 | `taskcenter` |
| [控制中心](plugins/nascenter/README.md) | 查看 CPU、内存、网络和硬盘状态 | `nascenter` |
| [SSH 恢复](plugins/sshrecovery/README.md) | 恢复 SSH、配置开机恢复、准备应急材料 | `sshrecovery` |
| [文件快传](plugins/quickshare/README.md) | 分享下载链接、接收上传 | `quickshare` |
| [下载中心](plugins/downloadcenter/README.md) | 下载直链、磁链和种子 | `downloadcenter` |
| [影视编辑](plugins/mediaeditor/README.md) | 修正影视资料、系列和季集信息 | `mediaeditor` |

## 安装前准备

1. 在小米客户端登录 NAS，完成账号和存储池初始化。
2. 确认电脑可以用 **root SSH** 登录 NAS。尚未开启 SSH 时，先看[独立脚本说明](scripts/README.md)，选择匹配固件的开启脚本。
3. 准备完整离线套件 `xiaomi-nas-suite-发布标识-arm64.tar.gz`。本地构建产物在 `dist/`；已发布版本从[项目发布页](https://github.com/daixu0502/xiaomi-nas-plugin/releases)下载。首次安装请选择完整套件，单插件包和组件包用于在线更新。
4. Windows 用户在 **Ubuntu / WSL 终端**运行以下命令，Linux 用户使用终端。电脑需要 Python 3.9+、OpenSSH 客户端、tar 和 OpenSSL；NAS 需要 Python 3.9+、systemd 及原厂插件环境。安装器不会自动升级系统依赖。

完整套件包含八插件、公共组件和校验过的 ARM64 默认内核，安装及默认首次启动可离线完成。导入网络订阅、下载文件等功能仍需要相应网络。

## 运行入口

在 WSL 或 Linux 解压下载的完整套件，然后进入解压目录。以下示例中的文件名、NAS 地址和账号请换成自己的值。

```sh
mkdir -p nas-suite
tar -xzf xiaomi-nas-suite-发布标识-arm64.tar.gz -C nas-suite
cd nas-suite
sh manage.sh
```

无参数时打开中文菜单。菜单中可用逗号分隔序号来多选，输入 `all` 全选。电脑端命令加 `--ip NAS地址`，也可按菜单提示输入地址。直接在 NAS 的 root SSH 终端运行时省略 `--ip`。

## 中文菜单与命令

每个操作支持位置命令和长选项两种写法。例如 `sh manage.sh recover` 与 `sh manage.sh --recover` 等效，一次选择一个操作。

| 菜单 | 命令或别名 | 功能 |
| --- | --- | --- |
| 1. 安装插件 | `install` / `--install` | 安装所选插件。新插件默认启用，启动所选后台服务和任务调度。SSH 登录及开机恢复在 SSH 恢复插件内配置。 |
| 2. 旧版切换／保留数据重装 | `reinstall` / `--reinstall` | 重装已安装的插件，保留配置、任务、SSH 材料、已更新内核和启停状态。无筛选时处理所有账号的已有插件。 |
| 3. 从离线套件更新 | `update` / `--update` | 用完整套件更新所选的已安装插件，保留数据、已更新内核和启停状态。 |
| 4. 彻底卸载插件及数据 | `uninstall` / `--uninstall` | 撤销授权并删除插件、配置、任务、断点、专属恢复材料和快照。用户下载、媒体文件、Docker 容器与卷、独立维护工具各自管理。 |
| 5. 修复插件 | `repair` / `--repair` | 用设备上的恢复快照补回插件源码、磁贴和登记。需要原有持久数据与存储池可用。 |
| 6. 查看状态 | `status` / `--status` | 查看 NAS 账号、已装版本、入口启用状态、服务状态和未完成事务。 |
| 7. 覆盖恢复八个插件 | `recover` / `--recover` | 用签名完整套件重建所选账号的八个插件，保留可用的持久数据，按新装初始化缺失数据。重建源码、入口及登记，启用插件并启动后台服务和任务调度。 |

### 运行参数

| 参数 | 用法 |
| --- | --- |
| `--ip 地址` | 电脑连接 NAS 的 IPv4 地址或 SSH 主机名。NAS 本机运行省略。 |
| `--users 账号列表` | 用逗号分隔实际 NAS 账号 ID，例如 `u123456,u654321`。可用 `status` 查看。 |
| `--all-users` | 选择所有 NAS 账号。与 `--users` 二选一。 |
| `--plugins 插件列表` | 用逗号分隔本页插件表中的 ID，例如 `mihomo,quickshare`。覆盖恢复固定处理八个插件。 |
| `--all-plugins` | 选择全部八类插件；更新、重装、修复、卸载仅处理其中已安装的插件。与 `--plugins` 二选一。 |
| `--pool 池名` | 选择可用的已挂载存储池，例如 `pool1`。安装或覆盖恢复无法确定池时使用。 |
| `--bundle 路径` | 指定已解压的完整套件目录或 `.tar.gz`。解压目录默认使用自身，源码仓库默认读取 `dist/suite-artifacts.json` 指向的套件。 |
| `--dry-run` | 只检查或显示计划。覆盖恢复默认显示事务摘要，加 `--bundle` 可预检覆盖安装。 |
| `--yes` / `-y` | 跳过卸载、重装的交互确认，供非交互执行。 |
| `--json` | 将结果输出为 JSON，便于自动化读取。 |
| `--help` / `-h` | 显示命令行帮助。 |

```sh
sh manage.sh --status --ip 192.168.31.100
sh manage.sh --install --ip 192.168.31.100 --users u123456 --plugins mihomo,quickshare --dry-run
sh manage.sh --update --ip 192.168.31.100 --users u123456 --all-plugins
sh manage.sh --repair --ip 192.168.31.100 --users u123456 --plugins quickshare
sh manage.sh --recover --ip 192.168.31.100 --users u123456
```

覆盖恢复适用于磁贴消失、源码或目录损坏、旧事务回退失败的情况。先确认使用本次或更新的完整套件。所选账号涉及的旧事务会保留在 NAS 的受保护目录，设备上的共享事务涉及其他账号时需把相应账号一起纳入恢复。完成后用 `sh manage.sh --recover --ip NAS地址 --dry-run --json` 查看事务摘要，再检查 APP 和电脑端磁贴。反馈问题时可附摘要和报错，事务备份可能含有密钥和分享记录，请留在设备本地。

卸载前请导出所需资料。卸载会处理已挂载池中的规范目录，对异常链接只移除链接本身；未挂载池的清理会等待挂载。只在原厂应用市场删除磁贴可能触发自动补回，彻底卸载请使用菜单第 4 项。

### 插件页面在线更新

点击电脑端左下角或手机端底部的版本号，依次选择“检查更新”和“立即更新”。更新组件 2.0.2 起，同账号的插件复用最近六小时内已验证的清单。关闭页面后更新继续，完成后重新打开插件窗口。

在线包使用设备已经安装的 Mihomo、aria2 和 qBittorrent 内核。内核缺失时使用完整套件重装。从更新器 2.0.0 首次升级时，先更新一个有更新的非内核插件，再更新 Mihomo 或下载中心。更早的更新器和只安装了内核插件的设备可使用菜单第 3 项。更新代理按 NAS 账号共用，代理连接失败时保留代理设置。

## 项目结构与文档

```text
xiaomi-nas-plugin/
├── dist/                 最新安装包与校验清单（本地生成）
├── docs/                 使用、开发和目录规范
├── plugins/
│   ├── common/           公共组件与共享源码
│   └── 八个插件目录/
├── scripts/              NAS 独立成品脚本
├── workspace-tools/      构建、同步、检查及独立脚本源码
├── manage.sh             唯一插件管理入口
├── README.md
└── AGENTS.md
```

- [文档索引](docs/README.md)：数据布局、开发规范和验收记录。
- [独立脚本](scripts/README.md)：首次开启 SSH、开机恢复、Docker 网络及升级。
- [公共组件](plugins/common/README.md)：组件职责和安装边界。
- [构建与检查](workspace-tools/README.md)：维护源码、离线打包和本地验证。
