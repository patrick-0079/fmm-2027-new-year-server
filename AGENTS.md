# 服务端开发

先读 [README](README.md)，确认当前分支和未提交内容。`develop` 承担日常开发，验证后合入 `main`。独立构建不依赖前端源码或预生成的客户端目录。

## 修改边界

- `src/http.rs` 和 `src/session.rs` 处理来源、登录和会话。保留 OPAQUE、一次性票据、消息上限、授权复核和限流。日志不写客户端正文、凭据或真实玩家数据。
- `src/room` 裁决玩法。涉及真实玩家、观战者、机器人或断线座位时，一并验证私有手牌、计分、重连和跨年停表。游戏时钟与真实时间分开。
- `src/store`、`src/archive` 与 SQLite 迁移应先验证旧库副本、写入顺序、故障恢复和回退。测试只用合成数据和临时目录。禁止对线上执行测试。
- 协议由本仓库的 [protocol](protocol/README.md) 管理。改动必须覆盖固定样本、Rust 校验、测试驱动和客户端副本。独立验证游戏编号与物品顺序。保持数据库版本、进程版本和线协议版本相互独立。
- 生产配置、证书、账号、日志、备份、实际主机及调试报告留在 Git 之外。示例使用回环或保留域名。保留 MITNC-1.0 及第三方许可。

## 验收与发布

提交前运行 `cargo fmt --check`、`cargo test --locked`、`cargo build --release --locked`。安装 Node.js 测试依赖后运行 `npm test`、`npm run test:integration`。改变部署脚本时检查 shell 语法并在隔离环境测试。只提交审阅后的文件，复查暂存区、历史、提交身份、文档链接与依赖声明。

仅在获得发布指令后手动部署 `main`。先测试、提交、推送，比较 `git ls-remote origin refs/heads/main` 与 `git rev-parse HEAD`，确认 `git status --porcelain` 为空。仅用核验提交重建，上传前重复核对，失败时停止。按[升级手册](docs/upgrading.md)确认玩家状态、备份、保留上一程序和回退数据，发布后核实运行状态。不要在 Git 推送时自动部署。

在 Linux 使用 `bash tools/verify-release.sh --check-only` 检查提交和工作树。`--build` 还会写入提交标识、构建稳定版、复核并打印程序摘要。此工具不会启动服务。实际部署与回退见[部署说明](docs/deployment.md)。
