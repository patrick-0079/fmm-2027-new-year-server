# 配置

可执行程序从进程环境读取配置。使用 `export` 或 systemd 的 `EnvironmentFile`，程序不会自动读取仓库的 .env。示例见 [game.env.example](../examples/game.env.example)。

| 名称 | 默认值与含义 |
| --- | --- |
| `FMM_CLIENT_ORIGINS` | 必填。英文逗号分隔的完整来源。包含协议和非默认端口，不含路径、斜线、用户信息、查询或通配符。HTTP 只允许回环。 |
| `FMM_BIND`、`PORT` | 默认 `127.0.0.1` 和 `15790`。非回环监听必须同时提供证书和私钥。 |
| `FMM_CERT`、`FMM_KEY` | PEM 证书链与私钥文件。两者一起设置，证书须与客户端访问的主机匹配。 |
| `FMM_DB`、`FMM_BACKUPS` | 默认 `data/game.sqlite` 和 `backups`。管理命令和进程指向同一数据库，数据库目录不能由组或其他用户写入。 |
| `FMM_LOG_DIR` | 默认数据库旁的 `logs` 目录。游戏日志写在其 `game` 子目录。 |
| `FMM_CAPACITY` | 同时在线上限 1–100，默认 80。请按实测容量调整。 |
| `FMM_WORKERS` | 1 或 2，默认 1，控制 Tokio 调度。 |
| `FMM_ROOM_ACTORS` | 0 或 1，默认 0。改变房间调度后应重新做压力和恢复测试。 |
| `FMM_MAHJONG`、`FMM_DOUDIZHU`、`FMM_PROPERTY`、`FMM_SNOW` | 设为 0 关闭对应小游戏，其他情况默认启用。 |
| `FMM_GAME_PAUSES` | 暂停窗口的 JSON 数组。每项有 `start` 和 `resume` 两个毫秒时间戳，最多 128 个，包含恢复投票的窗口不能重叠。未设置时使用跨年窗口，`[]` 关闭计划暂停。 |
| `FMM_GUARD_CONFIG` | 可选的安全运行策略 JSON 文件。见 [guard.example.json](../examples/guard.example.json)。 |
| `FMM_RELIABILITY` | `auto`、`observe` 或 `off`，覆盖策略文件的 mode。 |
| `FMM_METRICS` | `seconds` 在本机性能测试中记录逐秒指标。 |
| `FMM_MEADOW_SEED` | 用于可重现的花海布局。已有存档应保持一致。 |

`FMM_RELEASE_ID` 是构建期可选标识。只使用公开版本或提交号。不要把账号、真实地址或私有路径编译进程序。

自建应用客户端需额外允许其固定的本地资源来源。以客户端文档中的精确来源为准，不能将自定义服务器 URL 误填为前端来源。

| 客户端 | 需要允许的前端来源 |
| --- | --- |
| Windows 本地资源 | `https://app.fmm.invalid` |
| Android WebView 本地资源 | `https://appassets.androidplatform.net` |
| 浏览器 | 自己托管静态文件的 HTTPS 来源，含非默认端口 |

前两项由应用在设备上处理资源请求，不是需要对外提供的站点。仅启用实际提供的客户端。来源校验不能替代玩家认证。
