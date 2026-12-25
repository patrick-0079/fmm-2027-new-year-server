# 容量与复测

默认准入 80 人、单调度线程，最多可配置 100 人。人数上限只控制准入。可用容量还取决于网络延迟、CPU 配额、SQLite 同步耗时、同时观战人数、机器人与烟花密度。不要把一次本地结果当作公网承诺。

## 可重复的本地压测

先在 Linux 构建环境中运行 `cargo build --release --locked` 和 `npm ci`。把程序、测试和锁定的依赖复制到只有 lo 网卡的隔离容器（例如 Podman 的 --network=none 模式），在容器中准备仅供本机的临时证书。下列命令创建合成账号、回环监听和新的测试存档，不使用已有游戏服务。测试结束后妥善清理临时私钥与测试日志。

```bash
umask 077
sandbox=$(mktemp -d)
export FMM_CERT="$sandbox/cert.pem" FMM_KEY="$sandbox/key.pem"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' -addext 'basicConstraints=critical,CA:FALSE' -config /dev/null \
  -keyout "$FMM_KEY" -out "$FMM_CERT"
export NODE_EXTRA_CA_CERTS="$FMM_CERT"
node tests/arcade-load.mjs target/release/fmm-game 30 crowd50
```

先做短时冒烟，再在相同 CPU、内存、二进制和网络条件下对比 `crowd50`、`crowd80`、`mixed`、`blend` 与 `login` 等场景。每轮记录持续时间、在线人数、机器人数量、客户端延迟分位数、断线、队列水位、CPU、内存和有效样本量。另用 `tests/assurance` 下的脚本验证降级、检查点和恢复。历史比较工具的容器模式需要两份已验证的 Linux 程序、匹配的测试驱动与指定的 CPU 配额。普通自建者可直接运行上面的独立测试。

公开结果只保留场景、版本、约束和聚合指标。舍弃真实日志、主机信息、原始帧、玩家数据、通知内容和运行目录。

## 独立资源配额

[双容器驱动](../tests/perf/run-cage.mjs)适用于本机 Podman 和至少 8 个逻辑核。它为服务和测试客户端各限制 2 核、4 GiB，使用 CPU 2–3 和 6–7，并隔离外网。预先准备与运行环境相符的本地 Ubuntu 26.10 镜像。输入目录必须独占、可信，含 Linux 版 node、openssl、可执行程序 base-current、从仓库根目录打包 node_modules/ 的 modules.tar、打包 tests/ 与 protocol/ 和 catalog.json 的 suite.tar。动态库如有需要放在输入目录中。运行前审查归档并禁止绝对路径和父目录跳转。不要将凭据和实际数据库放入输入目录。

```bash
node tests/perf/run-cage.mjs /path/to/inputs /path/to/new-output suite base-current 30 crowd50,mixed 5
```

输出目录须为全新路径。用同一套兼容协议的测试客户端、更换程序和新输出路径重复测试，对比 runs.jsonl 和条件摘要。单容器案例与独立配额案例应分开报告。

## 仓库拆分回归

同一台本机 Linux 环境，Rust 1.97.1 的 release 构建，协议 fmm-v5。以拆分前的服务程序为基线，使用相同的测试驱动、临时证书、合成存档与回环传输。容器限制 4 核、4 GiB，驱动和服务共享配额。每个场景每个程序运行三次，每次 30 秒。表中取三次中位数。CPU 百分比以单核为 100%，延迟为应用层往返的第 95 百分位，内存为服务进程峰值。

| 场景 | CPU % 前 → 后 | 往返毫秒 前 → 后 | 峰值 MiB 前 → 后 |
| --- | ---: | ---: | ---: |
| 小镇集中 50 人 | 2.23 → 2.37 | 1.52 → 1.83 | 17.57 → 16.85 |
| 小镇集中 80 人 | 2.83 → 3.60 | 1.53 → 1.50 | 19.34 → 18.23 |
| 80 人，15 间游戏室，含 17 名观战玩家 | 5.27 → 5.43 | 1.43 → 1.24 | 20.23 → 19.11 |
| 20 人在场景，60 人在房间 | 5.03 → 5.43 | 2.02 → 1.81 | 19.86 → 19.39 |

24 次测试的断线、丢失、冲突、拒绝和服务内部错误计数均为零。小镇场景的 CPU 受共享配额影响，需结合独立配额结果判断。独立配额冒烟测试中，50 人集中和 80 人混合房间的往返 P99 分别为 1.56、1.42 毫秒。实际容量还需用目标网络、存储、运行时长和玩家分布复测。相关恢复用例见[故障演练](../tests/assurance/README.md)。
