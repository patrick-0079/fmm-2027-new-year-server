# Linux 管理工具

这些脚本用于自建的 Linux 主机。请从[部署手册](../docs/deployment.md)开始。激活和证书更新会修改本机系统配置并重启或重新加载游戏服务。首次启用前先在隔离环境检查目录、属主、证书与存档路径。

| 工具 | 目的 |
| --- | --- |
| install.sh、fmm-game.service、deploy-cert | 初始化、激活已核验程序、管理 systemd 运行环境及证书更新 |
| fmm-account、fmm-backup、fmm-logs | 账号管理、数据库备份、受限日志查询 |
| fmm-guard、fmm-watch、fmm-notify | 运行保护、本机存活检测和可选的独立通知 |
| fmm-recover、fmm-retire | 受控故障恢复与明确停服 |

辅助单元不随游戏自动启用。配置从[示例](../examples/)复制到主机私有目录，见[监控与恢复](../docs/monitoring.md)。通知配置只在私有目录中填写，默认关闭。
