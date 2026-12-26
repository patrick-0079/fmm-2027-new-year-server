# 在 Linux 自建服务

先在非特权用户下完成 [本地启动](../README.md) 和[存档恢复演练](database.md)。仅运行游戏可执行文件就能提供 API，静态资源由客户端单独托管。服务器不需要 Node.js 或浏览器。

## 自主管理的运行环境

1. 新建专用系统账号，给它独占的状态目录和日志目录。数据库、证书、备份和告警凭据放在源码目录以外。限制入站访问到实际使用的 TLS 端口。
2. 复制 [本地配置示例](../examples/game.env.example)，将监听、证书、密钥、数据库和允许来源替换为自己的值。跨机器使用时启用 `FMM_CERT` 与 `FMM_KEY`，客户端从 HTTPS 加载。不要放开任意 Origin，也不要关闭证书校验。
3. 以服务账号加载环境，执行 `fmm-game serve`。使用允许来源发出 `HEAD /api/login`，确认 204 与协议响应头。用临时测试账号做登录、进房、重连、退出和重启持久性验证。
4. 定期检查备份可读性与证书有效期。服务支持通过 SIGHUP 重新读取已更换的同路径证书。账号操作通过本机 CLI 进行。

## 使用仓库的 systemd 安装脚本

这套脚本用于独占安装目录的 Linux 主机，采用 systemd、GNU 工具、Python 3、OpenSSL、curl、runuser 和 Certbot。预设证书谱系名为 `fmm-game`，要求证书包含自有公网 IPv4 的 IP SAN。使用域名证书或其他目录布局时请按上一节自主管理。先审阅 [安装脚本](../ops/install.sh)、[服务单元](../ops/fmm-game.service) 和 [证书钩子](../ops/deploy-cert)。不要直接在已有的不同布局上运行脚本。

按 [AGENTS](../AGENTS.md) 核对稳定提交和干净工作树后，在可信的 Linux 构建机执行 `bash tools/verify-release.sh --build`。该工具仅构建并输出 SHA-256，在构建前后核对分支、远端提交和未提交内容，不执行上传或部署。将 `target/release/fmm-game` 放入独立、无符号链接的发布目录并命名为 `fmm-game`，再按[服务端文件清单](../ops/server-files.txt)保留相对路径复制 Linux 辅助程序。可在核验后的仓库根目录使用 `tar -cf - -T ops/server-files.txt | tar -xf - -C "$STAGING"`，先确认 `STAGING` 指向专用发布目录，启用 `set -o pipefail` 并检查返回值。勿复制本机 Web 控制台、依赖目录、测试或运行数据。校验传输前后的 SHA-256。仅管理员拥有并可写该目录和全部内容。保留第三方许可。不要上传源码树、数据库或本机配置。

在目标机发布目录中，管理员依次完成以下操作。先在隔离主机验证全部步骤。

```bash
bash ops/install.sh prepare
# 在主机侧准备匹配的证书，并设置 FMM_PUBLIC_IP 和 FMM_CLIENT_ORIGINS
# 可选配置使用 root 持有、fmm-game 组只读的 /etc/fmm/guard.json
bash ops/install.sh activate
systemctl is-active fmm-game.service
fmm-guard status
```

`prepare` 创建账号与私有目录。`activate` 生成 `/etc/fmm/game.env`，写入 TLS 文件、更新当前版本链接、安装命令和服务单元，重启后用本地回连校验证书与协议。可通过 `FMM_CAPACITY` 和 `FMM_SNOW` 调整脚本生成的配置。其他自定义环境须在每次激活前规划并保留。辅助监控及邮件服务需按[监控手册](monitoring.md)单独配置。

首次启动后使用 `fmm-account add visitor01 雪旅人` 创建测试账号。依次验证外部 HTTPS、WSS、存档、四款游戏和正常退出。已有安装请先按[升级手册](upgrading.md)备份，验证失败时冻结写入并逐项回退。
