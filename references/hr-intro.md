# 岗位定制介绍指南

每投递并核验一个新岗位，都应在 BOSS 默认招呼后补充一段针对该岗位 JD 的短介绍。默认招呼只负责建立会话，不能替代岗位匹配说明。

## 长度与结构

- **80–140 个汉字**，最多 **3 句**。
- **第一句**：身份、学历/工作背景（或届别）、到岗时间。
- **第二句**：从 `JdText` 提炼 2–3 个核心关键词，精准对应 `state/profile.json` 中的 1–2 条可验证证据与数字成果。
- **第三句**：表达沟通意愿（例如：`如需附件简历可随时发您，期待进一步沟通，谢谢！`）。
- **严谨原则**：
  - 严禁编造 `state/profile.json` 中不存在的经历、技能、语言、证书或实习时长。
  - 不写“精通”“非常优秀”等空泛自评，全部改用具体项目、工具和量化结果。
  - 未配置自动发附件操作时，不要谎称“附件简历已发”。

## 写作前必读输入

1. **`state/confirmed-batch.json`**：由 `verify` 自动导出，包含已核验岗位的 `Company`、`Recruiter`、`Title`、`Fragment`、`Flags` 和清洗后的完整 `JdText`。
2. **`state/profile.json`**：候选人的非敏感背景与量化证据库。

从 `JdText` 提取四类要素：
1. **业务/产品方向**：岗位所属业务线或核心职能。
2. **核心任务**：JD 职责列表里高频出现的前 2–3 个动作。
3. **硬技能与工具**：明确要求的语言、工具、方法论或行业经验。
4. **约束条件**：到岗天数、周期、学历/届别等（仅在简历事实满足时主动提及）。

## 结构化参考模板

```text
您好，我是[education]的[name]，[availability]。看到岗位聚焦[JD关键词1、JD关键词2]，我有[相关技能/经历]经验，曾[引用profile.json中的具体项目与量化结果]。如需附件简历可随时发您，期待进一步沟通，谢谢！
```

### 示例（数据分析 / 商业分析方向）

```text
您好，我是XX大学经管类本科在读的候选人，可月内到岗。看到岗位聚焦数据清洗、指标监控与业务分析，我有SQL/Python项目经验，曾处理数千条业务日志并搭建核心指标监控看板以定位转化漏斗问题。如需附件简历可随时发您，期待进一步沟通，谢谢！
```

## 发送流程与幂等保护

1. 为 `state/confirmed-batch.json` 中尚未发送过介绍的岗位生成消息，写入 `state/intro-messages.json`（格式见下）。
2. 先执行试跑检查会话是否可打开：
   ```bash
   node scripts/boss_cli.mjs send-intros --messages state/intro-messages.json --dry-run
   ```
3. 保持受控浏览器**不要最小化**且 BOSS 为当前标签页（通过 `launch` 启动的窗口已关闭遮挡降频并开启 CDP 焦点模拟，可被其他工作窗口遮挡在后台静默发送），正式发送：
   ```bash
   node scripts/boss_cli.mjs send-intros --messages state/intro-messages.json
   ```
4. 幂等与队列保护：
   - 脚本在 `state/boss.db` 中按 `job_id` 记录状态；已标记 `intro_sent` 的岗位会自动跳过（`SKIP_ALREADY_SENT`），不会重复骚扰同一 HR。
   - 每次输入消息前，脚本会读取当前会话中自己已发送的消息并做规范化比对；若相同开场白已存在，自动标记 `intro_sent` 并跳过（`SKIP_ALREADY_IN_CHAT`）。
   - 窗口隐藏（`CHAT_HIDDEN`）、会话未找到或发送后未通过 ACK 校验的条目会保留在 `intro_queued`（同时同步至 `state/pending-intros.json`），后续可直接运行 `node scripts/boss_cli.mjs send-intros` 重试队列，**不会覆盖丢失历史待发记录**。
   - 遇到 `CHAT_HIDDEN` 时只停止并等待用户把专用浏览器窗口切回可见；严禁使用任何 OS 级抢焦点、置前或置顶调用，也不得自动循环重试。

`state/intro-messages.json` 格式示例：

```json
[
  {
    "Company": "示例科技",
    "Recruiter": "李女士",
    "Title": "数据分析实习生",
    "Fragment": "aa90db7c0bc8b3c90nx_3dS_FFVY",
    "Message": "您好，我是..."
  }
]
```

## 禁忌

- 不把同一段通用模板一字不改地群发给所有岗位。
- 不编造 JD 要求但 `state/profile.json` 没有的技能或经历。
- 不给同一岗位 / 同一 HR 重复发送多条相似介绍。
- 收到对方明确拒绝后（可用 `sync-rejections` 同步）不再继续推销。
