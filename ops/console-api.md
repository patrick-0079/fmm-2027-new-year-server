# 本地控制台 v1

SSH 固定命令 `fmm-ops --console`，实际路径由授权密钥绑定。换行分隔 UTF-8 JSON。请求 `{id:1,op:"overview",args:{}}`，成功 `{id:1,ok:true,result:{...}}`，失败 `{id:1,ok:false,error:"中文简述"}`。ID 正整数。推送 `{event:"sample",data:{...}}` 和 `{event:"alert",data:{ts,level,message}}`。所有时间戳为 Unix 毫秒。所有列表返回 `{items:[...]}`，写操作必须传 `args.confirm=true`，结果含 message，结果未知不重试。角色 viewer、operator、accounts、admin。

## 浏览器与本机服务

本机 Web 服务只监听回环地址。浏览器仅从同源调用 `POST /api/<操作>`，请求体为 JSON 对象。校验 Host、Origin、会话授权标记和标签页标识。不要分享启动链接、地址片段或含请求头的网络记录。详见[启动说明](console/README.md)。

- `authorize` 将启动器生成的一次性标记兑换为本机会话。标记有效期 60 秒，网页加载时立即移除地址片段。会话仅供本标签页使用，本机服务重启后失效。
- `events` 打开当前标签页独占的 NDJSON 流，最先发送本机设置。流关闭时结束 SSH 进程。这里的 events 和远端查询保护事件的同名命令属于不同通道。
- `settings`、`save_settings` 管理本机连接列表和偏好。`direct` 仅列直连名称，`autoConnect` 指定一个已存名称或空字符串。移除名称时同步移除对应直连信息。
- `pick_key` 打开本机文件选择器并返回路径，取消返回空字符串。`connection` 按名称读取单个直连配置，`save_connection` 接收 `{alias,target:{host,port,user,keyPath},edit,automatic}`。这些操作仅在 SSH 断开时可用，不经 SSH 发送。
- `connect`、`disconnect` 按已存名称控制唯一 SSH 会话。页面首次收到本机设置后可自动连接，默认只读。`activity` 报告页面可见性与空闲状态，`unlock` 切换管理锁。
- `request` 只接收允许的操作名、参数与当前别名。写操作需解锁并确认。远端仍按系统身份独立核验权限。
- `history` 从本机汇总库取样。服务器分钟历史通过 `request` 单独查询。`download_backup` 与 `cancel_download` 管理单个下载，原始文件不会作为 Web 静态资源提供。
- `shutdown` 只在授权标签页断开 SSH 且无未结束请求时接受明确确认，关闭本机 Web 服务并使会话失效，不经 SSH 下发。

## SSH 只读操作

- `overview` 返回 {role,version,state,uptime,restarts,mode,capacity,sample,service,host,db,maintenance,archive,gauges,ws,pressure,controls,units}。state 为 healthy / starting / stopped / stalled / failed / unavailable / off，uptime 为秒，units 为 {game,watch,ops} 各状态字符串，controls 为 {login,rooms,fireworks,spectate,mahjong,doudizhu,property,snow} 布尔值，true 开放。service 到 pressure 复用 Rust guard status 同名字段。仅首次和按需获取完整 overview。
- `subscribe` {interval:2|10|60|120} 返回 {interval}，连接后由本机 Web 服务订阅，首帧和状态切换时接收 sample，随后按顶层字段合并 delta，无须重复轮询。sample 字段 {ts,ms,online,world,rooms,active,bots,viewers,slow,cpu,hostCpu,rss,free,rx,tx,wsRx,wsTx,rxPeak,txPeak,p50,p95,p99,retrans,drops,queued,pending,unexpected,resume,packed,level,admission,disk,db,wait,critical,state,capacity,festival,paused,missing}。cpu 为进程单核百分比，rss/free 字节，rx/tx 等为字节每秒，时延单位毫秒，retrans/packed 为百分比，queued 为网络消息数，pending 为网络字节，db 为队列长度，wait 为存档等待毫秒，missing 为字符串数组。异常时字段可缺失或 null。
- `players` 返回 {items:[{id,generation,name,scene,game,room,onlineSec,ping,queued,pending,rx,tx,resumes}]}，`player` {id} 返回该玩家详情，附加 outfit,perks,progress,scores。
- `rooms` 返回 {items:[{game,id,players,bots,viewers,phase,seconds,idleSec,paused,active,private,waiting,computeUs,broadcastUs,tx,members}]}，members 为数字 ID 数组，game 为 mahjong/doudizhu/property/snow。
- `accounts` {query,offset,limit} 分页 {total,items:[{id,account,name,enabled,perks,banId,bannedUntil}]}，perks 为字符串数组。
- `events` 保护记录、`logs` {minutes,level,event,player,room,limit,category} 筛选日志、`audit` 管理记录，返回 {items:[{ts,level,event,message}]}。logs 参数均可选，level 为大写，category 可选 audit/security/incident/recovery/storage/limit/metrics/game。
- `backups` 返回 {items:[{name,ts,size,verified}]}，`backup.read` {name,offset,limit} 最大 49152，返回 {data:标准base64,size,offset,eof,sha256}，首块给 SHA256，建议本机端写临时文件并核对摘要。
- `versions` 返回 {items:[{name,current,verified,previous}],actions}。actions 为主机策略允许的操作名，previous 标记唯一的回退目标。`jobs` 返回 {items:[{id,ts,action,text}]}，`history` {minutes} 返回最近分钟汇总 {items:[sample]}，最多 120 分钟。
- `check` {name} 校验指定备份，返回 {message,verified}。

## 管理

- `account` {action:add/reset/enable/disable/grant/revoke/clear-progress,account,name?,perk?} 返回 {message,password?}，perk 为 cow/starlight。批量由面板逐项处理。
- `kick` {id,generation}（必须使用当前玩家名单中的会话代次），`ban` {id,minutes} 返回 {job,until,message}，`unban` {id,job} 仅能解除账号当前 banId 对应的临时封禁，长期停用后需明确使用 enable。`room` {game,id,action:pause/resume/dissolve/void}。
- `broadcast` {text,player?,at?}，at 为定时时间，缺省立即，player 为数字 ID。`cancel` {id} 取消任务。`controls` 传 controls 的一个或多个布尔字段或 capacity 整数 1–100。`maintenance` {minutes} 广播后定时关闭新入场和开房。
- `protect` {mode:"auto"/"observe"/"0"…"5"}，`backup`、`recover` 无其它参数，异步请求返回 {accepted:true,message}，随后刷新 overview 核对。
- `service` {action:start/stop/restart/reload}，`release` {action:deploy/rollback,name} 选择服务器预先核验并许可的版本，`restore` {name} 离线恢复备份。需要额外主机授权，停服前必须无玩家、无未完成对局、无待写任务。
