# 独立运维服务与本机 Web 控制台

[本机 Web 控制台](console/README.md)通过 SSH 连接独立运维进程。可在 `ops/console` 中运行 `npm ci`、`npm run build` 和 `npm start`，用合成数据离线查看。服务端准备与旧通知程序迁移见[运维说明](operations.md)，接口约定见[控制台协议](console-api.md)。

Linux 脚本用于自建主机。请从[部署手册](../docs/deployment.md)开始。激活和证书更新会修改本机系统配置并重启或重新加载游戏服务。首次启用前先在隔离环境检查目录、属主、证书与存档路径。组装服务器文件时只使用[服务器清单](server-files.txt)，排除本机 Web 服务、构建依赖与测试用例。

| 工具 | 目的 |
| --- | --- |
| install.sh、fmm-game.service、deploy-cert | 初始化、激活已核验程序、管理 systemd 运行环境及证书更新 |
| fmm-account、fmm-backup、fmm-logs | 账号管理、数据库备份、受限日志查询 |
| fmm-guard、fmm-watch | 运行保护与独立存活检测 |
| fmm-ops、fmm_ops/ | 独立的管理服务、受限 SSH 通道、可选主机操作及告警投递 |
| fmm-recover、fmm-retire | 受控故障恢复与明确停服 |

辅助单元不随游戏自动启用。配置从[示例](../examples/)复制到主机私有目录，见[监控与恢复](../docs/monitoring.md)。通知配置只在私有目录中填写，默认关闭。

入口脚本必须与同版本的模块目录一起安装。基础单元仅开本机控制通道，邮件通过可选的服务覆盖项加入同一进程。主机操作和恢复另行授权。运维策略[示例](examples/)不预设可连接的用户、主机或上线版本。
