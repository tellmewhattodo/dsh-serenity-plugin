# 文档索引

> 现行文档共六卷 ＋ 本索引。2026-12-30 重构重写：旧版 90 余份设计稿/审计稿已删除，历史从 git 历史查。
> 本仓是 `@shgroup/dsh-serenity-hooks`（DSH 运行时 ACC 插件）；项目介绍与安装见根 [README](../README.md)。

| 卷 | 是什么 | 什么时候读 |
|---|---|---|
| [01-architecture.md](01-architecture.md) | 本体册：一个工具、域的划分、依赖方向与护栏、七条主链、真相源卡、不变量 I1–I15、债务账 | 第一次进入 / 改架构 / 判断一样东西该放哪 |
| [02-host.md](02-host.md) | 宿主（DSH）契约面：版本档、服务表、事件表、seams、类型反证、宿主适配步骤与沿革 | 升宿主 / 加服务调用 / 排 host contract 问题 |
| [03-tools-and-commands.md](03-tools-and-commands.md) | 唯一工具 `serenity_bash` 与它的原生命令、执行流水线、各能力模块、怎么加一条命令 | 查命令 / 加命令 / 改工具面 |
| [04-lifecycle.md](04-lifecycle.md) | 轨迹的一生：创建/绑定/换代/归档、唤醒投递、CRO、sidecar、订阅、注入通路、状态文件 | 改轨迹机制 / 排查投递与注入 |
| [05-operations.md](05-operations.md) | 开发与运维：dsp-develop、门禁与测试纪律、部署与发布、端口与对外面、安全边界、排障 | 交付 / 部署 / 排障 / 加测试 |
| [06-meeting-recording.md](06-meeting-recording.md) | 语音记录：面板入口、`/serenity/meeting/*` 接口、ASR 引擎层、1 分钟阈值与注入语义、配置 | 改语音记录 / 排查录音转写 |

其它：[CHANGELOG.md](../CHANGELOG.md)（近四个正式版摘要 ＋ 跨版本索引）｜[README.en.md](../README.en.md)（English）。

第一次读：01 → 02 → 03 → 04 → 05。改代码前先看 01 的依赖方向与不变量表；交付按 05 的门禁走。
