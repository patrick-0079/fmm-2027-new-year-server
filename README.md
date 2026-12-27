# 芙芙的跨年夜 · 联机服务器

供朋友自建花园的 Rust 服务端。游戏进程提供 HTTPS 登录、二进制 WebSocket、SQLite 存档和本机管理命令。它负责场景互动、房间邀请、观战、机器人、小游戏计分及跨年暂停。网页、Windows 和 Android 客户端在[独立仓库](https://github.com/patrick-0079/fmm-2027-new-year-client)维护。

## 五分钟走通本机流程

需要 Linux、支持 Rust 2024 的近期稳定工具链，以及 C/C++ 编译器、CMake、Perl 和构建工具。SQLite 随依赖编译。原生 Windows 请使用 WSL 的 Linux 文件系统，服务依赖 Unix 信号、权限、套接字和 Linux 进程信息。

```bash
cargo build --release --locked
cargo test --locked
umask 077
export FMM_CLIENT_ORIGINS=http://127.0.0.1:4390
export FMM_DB="$PWD/data/garden.sqlite"
./target/release/fmm-game account add visitor01 雪旅人
./target/release/fmm-game serve
```

开户命令会在本机终端显示一次随机密码，请私下保存。不要将终端输出写进仓库。用另一个终端检查服务。

```bash
curl -fsSI -H 'Origin: http://127.0.0.1:4390' http://127.0.0.1:15790/api/login
```

返回 204 与 `X-FMM-Protocol: fmm-v7` 后，在 `multiplayer-web` 分支运行 `npm ci`，再用 `FMM_API_ORIGIN=http://127.0.0.1:15790 npm run dev:multiplayer` 启动网页，通过 `http://127.0.0.1:4390` 登录。服务端不托管页面。回环以外的连接需启用 TLS，客户端的来源也需进入白名单。

## 自建与运维

| 目标 | 入口 |
| --- | --- |
| 配置监听、客户端来源和游戏开关 | [配置](docs/configuration.md) · [示例文件](examples/) |
| 使用 Linux、systemd 和 TLS | [部署](docs/deployment.md) |
| 创建或停用账号、管理权益 | [账号](docs/accounts.md) |
| 检查、备份和恢复存档 | [数据库](docs/database.md) |
| 了解小游戏或跨年行为 | [玩法](docs/minigames.md) |
| 接入客户端、检查兼容性 | [协议](docs/protocol.md) · [固定样本](protocol/) |
| 监控、保护与故障处理 | [监控](docs/monitoring.md) · [容量测试](docs/performance.md) |
| 使用本机 SSH 运维面板 | [本机 Web 控制台](ops/console/README.md) · [独立运维服务](ops/operations.md) · [本机接口](ops/console-api.md) |
| 升级或回退 | [迁移手册](docs/upgrading.md) |

## 验证

Rust 构建和单测独立于客户端和 Node.js。若需运行真实登录与房间测试，另装 Node.js 24.12+，在仓库根目录执行以下命令。测试创建临时账号和临时数据库，仅访问本机回环。

```bash
npm ci
npm test
npm run test:integration
```

`main` 是稳定分支，日常开发在 `develop`。只做手动部署，流程见 [AGENTS.md](AGENTS.md)。安全问题请看 [SECURITY.md](SECURITY.md)。

项目源码采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，含使用方限制。依赖遵循[各自的许可](THIRD_PARTY.md)。
