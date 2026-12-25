# 账号与权益

在服务账号下使用同一份 `FMM_DB`。安装了运维工具后，可将下列 `./target/release/fmm-game account` 换成管理员执行的 `fmm-account`。

```bash
./target/release/fmm-game account add visitor01 雪旅人
./target/release/fmm-game account id visitor01
./target/release/fmm-game account perks visitor01
./target/release/fmm-game account grant visitor01 cow
./target/release/fmm-game account revoke visitor01 cow
./target/release/fmm-game account reset visitor01
./target/release/fmm-game account disable visitor01
./target/release/fmm-game account enable visitor01
```

逐条选择需要的操作。用户名使用 3–24 位英文字母、数字或下划线，按小写比较。昵称使用 1–12 个汉字、字母或数字，不放连续五位数字或联系方式。

开户和重置会生成随机密码，仅在可信终端操作。若使用 `--password-stdin`，通过私有输入通道提供密码，勿放入命令参数、日志或脚本。重置密码无需删除角色。新登录可替换同账号先前会话。对丢失设备先停用账号，再确认身份、重置和启用。

`cow` 是奶牛套装，`starlight` 是星光特效。两项单独发放与撤回。权限记录保存在 SQLite，示例 [permissions.example.json](../examples/permissions.example.json) 只供管理员按账号核对，程序不会自动导入。`account list` 输出涉及玩家隐私。`clear-progress` 会清除进度，不要把它当成改密码或解除卡住状态的方法。
