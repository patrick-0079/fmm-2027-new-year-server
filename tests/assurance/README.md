# 故障与恢复演练

在 Linux 上完成 `cargo build --release --locked`、`npm ci`，从仓库根目录运行。保持与生产机器隔离。测试仅使用合成数据、临时目录与回环服务。不要将已有数据库、告警目标或凭据传给测试程序。

```bash
for name in calendar frozen restart scores hanchan audit journal levels absent chain resources wave
do
  node "tests/assurance/$name.mjs" target/release/fmm-game || exit 1
done
python3 tests/assurance/credentials.py
python3 tests/assurance/alerts.py
python3 tests/assurance/processes.py ./target/release/fmm-game
```

| 用例 | 内容 |
| --- | --- |
| calendar、frozen | 跨年窗口、停表与恢复边界 |
| restart、scores、hanchan | 对局与款项恢复、结算重放、整场麻将 |
| audit、journal、levels | 观战审计、写入失败、压力分级及回升 |
| absent、chain | 空座、失联、连续崩溃与损坏文件保护 |
| resources、wave | 日志和存档故障、备份检查、80 人同时恢复 |
| credentials、alerts、processes | 本机凭据权限、通知、进程和停服保护 |

## 运维链路

仅在一次性 Linux 容器内执行。使用独立进程和文件系统、`--network=none`、当前构建的 Linux 游戏程序、Python 3.11+ 和 Node.js 24.12+。容器中不得挂载服务器配置、账号、备份或主机运行目录。需要能创建专属的 `/run/fmm-ops`，主机权限用例需要容器内 root。测试会拒绝存在其他网卡的环境。

```bash
python3 -I ops/tests/operations.py -v
node ops/tests/operations.mjs
```

- Python 用例检查角色、排期权限变化和过期、无效计数窗口、日志筛选、停服前置条件、真实临时库的离线恢复及完整回退文件。主机单元调用用模拟对象替代。
- Node.js 用例启动真实游戏、运维进程和标准输入输出转发器。六名临时客户端覆盖四种玩法、观战隐私、准入与重连、封禁和权益、目标通知、备份限速下载及摘要核验。本机 Web 测试另见[控制台说明](../../ops/console/README.md)。

`pressure.mjs` 只允许在专用的隔离容器中运行。条件为只有 lo 网卡、2 个 CPU 配额、4 GiB 内存限制，启动时内存占用小于 192 MiB。它会真实增加资源负载并验证降级和恢复，禁止在宿主机直接执行。可先用 `resources.mjs` 检查不依赖真实高负载的路径。

## 浏览器重启用例

`preview.sh` 只供一次性 Podman 容器使用。准备独占的只读输入目录，含 Linux 可执行文件 `base-current`、Node.js 24 的 `node` 和本目录的 `preview.sh`、`preview.cjs`，必要时放入相应运行库。通过临时进程环境传递新生成的 `FMM_PASS_A`、`FMM_PASS_B`。容器使用独立的临时数据库。转发仅用于让本机浏览器连接容器内的回环服务，宿主端口必须限定在 127.0.0.1。

```bash
podman run --detach --rm --label local.fmm.rehearsal=restart-browser \
  -p 127.0.0.1:18954:18955 -e FMM_PASS_A -e FMM_PASS_B \
  -v /path/to/inputs:/qa:ro ubuntu:26.10 bash /qa/preview.sh current
```

在客户端 multiplayer-web 分支设置 `FMM_API_ORIGIN=http://127.0.0.1:18954`，用 `npm run build:multiplayer` 重新构建。将本次完整容器 ID 传给 `FMM_TEST_RESTART_ID`，保留相同的两个临时密码，运行 `node client/tests/restart-browser.mjs`。它会中止测试子进程并验证自动重连和座位恢复。结束后仅停止本次创建的容器并清理进程环境。跨年时钟演练另见服务端 `src/rehearsal.rs` 和客户端 `client/tests/rehearsal.mjs`。
