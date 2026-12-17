# Sigma 治理约束审查报告

- 日期：2026-12-14
- 范围：`src/`（core / permissions / compaction / session / tools / agent）、`desktop/renderer`
- 方法：只读通读 + 逐条对照四条约束，未做任何代码改动
- 结论落点：见 `.claude/skills/build-personal-agent/SKILL.md` v2 §2 红线、§13 对照表

## 结论速览

| 约束                          | 判定   | 阻断级问题 | 最严重问题                         |
| --------------------------- | ---- | ----- | ----------------------------- |
| C1 受控边界与权限收缩                | 部分具备 | 3     | 全自动模式一键切换，零确认、零审计             |
| C2 压缩 + 完整记忆 + 索引 + 反查      | 不具备  | 4     | 压缩是**销毁式**的：被压掉的原文从未落盘        |
| C3 固定执行流水线                  | 不具备  | 5     | loop 是"模型自由决策"单段式，无阶段、无步骤、无挂起 |
| C4 可追踪 / 可中断 / 断点续跑 / 步骤思考态 | 部分具备 | 4     | 中断即丢弃半截回复，无断点，无法续跑            |
|                             |      |       |                               |

一句话结论：**harness 层（工具、权限偏序、会话、事件流）是合格且干净的；治理层（边界门禁、记忆归档、流水线、断点）基本是空白的。** 四条约束里只有 C1 和 C4 各有一半地基，C2/C3 需要新建模块。

---

## C1 受控边界与权限收缩

**已具备**：`permissions/types.ts` 的偏序模型、`policy.ts` 的纯函数 `authorize`、未注册工具默认 `dangerFullAccess`、`write_file`/`edit_file` 的工作区词法 confinement（`write-file.ts:29-35`、`fs-utils.resolveInsideWorkspace`）、`workspaceWrite` 下 bash 走 y/N。

**不合理之处**：

1. **全自动模式没有门禁（最严重）**
   `commands/index.ts:199` 直接 `ctx.deps.permissions.mode = target`；`desktop/renderer/src/store.ts:770-783` 一次点击即写引擎。`allow` 在 `policy.ts:27-28` 是第一优先分支，一旦切过去，连 MCP 未知工具（`registry.requiredFor` 兜底 `dangerFullAccess`）也零确认执行。这违反"全自动模式需要用户确认才开启"。
2. **敏感操作仍由 agent 执行**
   bash 本质是"模型写命令 → 用户 y/N → **agent 跑**"。约束要求收缩为"用户执行"，当前没有任何 handoff 通道（不给完整命令复制、不回收执行结果）。
3. **授权信息不足以做判断**
   `core/loop.ts:191` 调用 `summarizeInput`（定义在 `:231-236`），把入参截到 200 字符。多行脚本、长 `sed` 表达式在 y/N 弹窗里看不全，用户是在"看不清"的状态下授权。
4. **拒绝不可记忆**
   `authorize` 无状态，用户刚拒绝的同一条命令，模型下一轮原样重发仍会再次弹窗。既骚扰用户，也让"拒绝"没有约束力。
5. **无审计**
   模式切换与危险执行只 `emit notice`（`engine.ts:504-507`），不落盘。出了事无法回溯"当时是什么模式、谁授权的"。

**优化方向**：敏感度分级（reversible/sensitive/irreversible）→ 敏感与不可逆一律 `handoff`；自动模式改为带作用域与到期的 `AutoModeGrant`，只能由 UI 二次确认授予；授权摘要给全文（长文本折叠但可展开）；拒绝在回合内 sticky；所有 gate 决策写 append-only 审计。

---

## C2 上下文压缩 / 完整记忆 / 索引 / 反查

**已具备**：双阈值判定、`HeuristicSummarizer`/`ModelSummarizer` 两档、切点只落纯文本 user 消息（`compaction/index.ts:54-63`），这几处设计是对的，可以保留。

**不合理之处**：

1. **销毁式压缩，原文永久丢失（最严重）**
   `compaction/index.ts:41-49` 直接 `session.messages = [system 摘要, ...kept]`；紧接着 `agent/engine.ts:443-446` 的 `persistAsync()` 用当前 `session.messages` 覆盖会话文件。被压掉的几百条消息**没有任何一份副本**，约束要求的"完整上下文记忆"目前为零。
2. **没有记忆文件夹、没有索引**
   `~/.sigma/` 下只有 `sessions/ config.json credentials.json todos.json mcp.json`。（`.workbuddy/memory/*.md` 是 Claude Code 侧的手写笔记，不是引擎管理的记忆。）
3. **摘要不能反查**
   摘要是一段自由文本（`model-summarizer.ts:20-24`），不带段 id、消息区间、hash。即使将来落了盘，模型也无从知道"哪段摘要对应哪份原文"，索引无从建立。
4. **没有回查闭环**
   没有 `memory_search`/`memory_read` 工具，`prompts/system.ts` 也没有任何"不确定先查记忆"的指令。幻觉既无法被自己发现，也没有"查完还不确定就交用户裁决"的收口。

**优化方向**：压缩改为 **archive-first**（先无损落盘 → 生成带指针的摘要 → 原子替换，任一步失败则放弃压缩）；`~/.sigma/memory/<sessionId>/NNNN-full.json` + `index.json` + 人读 `INDEX.md`；摘要首行强制 `archive: <id> · messages[a..b] · sha256:<8>`；新增检索工具 + 五级反幻觉阶梯（上下文 → 摘要 → 回查原文 → 工具实测 → 问用户）。

---

## C3 固定执行流水线

**判定：不具备。** `core/loop.ts` 是单段式：push 用户消息 → 模型自由决定调什么工具 → 直到没有 tool_use。你列的六个环节全部缺失：

| 约束要求的环节 | 现状 | 证据 |
|---|---|---|
| message → 摘要 | 只有会话标题（24 字截断，非任务摘要），不进模型 | `session/store.ts:277-284` |
| 按摘要分步骤 | 无计划对象；`todo_write` 是用户级待办，不进 loop、不强制 | `tools/todo.ts` |
| 先查用户指定位置是否有对应步骤文件 | 无此逻辑 | 无 |
| 没有则扫最外层找相似命名目录→递归 | 只有无策略的 `glob`/`grep`，无相似度打分、无候选留痕 | `tools/glob.ts`、`tools/grep.ts` |
| 全找不到则挂起，后续步骤命中再引用 | 无 `suspended` 状态、无 `resolve` 通道 | 无 |
| 编辑前先发现可用 skill/工具/第三方 | `tool_search` 只服务延迟工具加载，不是"动手前的强制探测"；引擎无 skill 概念，无 `which` 探测 | `tools/tool-search.ts` |
| 编辑后校验语法 / 是否符合分解步骤 | 写文件只回 `{ok, path, bytes}`，无语法、无类型、无意图核对 | `write-file.ts:43-50`、`edit-file.ts:65-70` |
| 完成后与原始 message 比对 | 无验收阶段；`TurnSummary` 只有 `iterations/usage` | `core/types.ts:33-40` |

**优化方向**：七阶段状态机（ingest → plan → locate → capability → act → verify-step → verify-turn），`TurnPlan` 落盘；定位做成固定 4 级 fallback 并写候选报告；能力探测按 skill → 已注册 → 延迟 → MCP → 外部 CLI 顺序，命中记 `reused`；校验分"语法/类型"与"doneWhen 逐条"两层，修复上限 2 轮后升级用户；最终产出 `{done, missing, deviations, unverified}`，`unverified` 不许宣称完成。

---

## C4 可追踪 / 可中断 / 断点续跑 / 步骤思考态

**已具备**：`AgentEvent` 单一事件流、`AbortController` 全链路传 `signal`、bash 树杀、工具级 `tool_result` 带耗时与预览、thinking 流式渲染。

**不合理之处**：

1. **中断即丢弃**
   `agent/engine.ts:411-414` 明确「已中断；本轮未完成的回复已丢弃」，且不留任何"执行到第几步、正在跑哪个工具、参数是什么"。约束要求保留中断点。
2. **断点不落盘**
   中断点只存在于内存 `AbortController`；关窗/崩溃全失。同时 `runTurn` 开头已 push 用户消息（`loop.ts:38-43`），中断后留下一条无回复的 user 消息，下一轮变成连续两条 user，`forkFromTurn` 里专门补偿这个现象（`engine.ts:574-580`），说明这是个已知的脏状态。
3. **只有轮级状态，没有步级**
   `TurnSummary` 是 `{iterations, usage, autoCompacted}`；`computeTurns` 只能切到"轮"（`session/turns.ts`）；撤回/分叉都是轮级。没有 `pending/running/waiting-user/done/failed/suspended/skipped` 这套步骤状态。
4. **思考过程存在但不归属**
   `thinking_delta` 是流式渲染的，但没有 `stepId`，也没有"这步的结论是什么、为什么这么做"的结构化摘要，UI 无法呈现"思考步骤的状态"。

**优化方向**：`TraceEvent` append-only 落 `traces/<sessionId>.jsonl`；`checkpoint.json` 原子写（含 `phase/stepId/messagesLength/planHash`）；中断拆 `pause`（默认，可续）/`cancel`（留证据不续）/`discard`（显式丢弃）；恢复时校验 `planHash` 与消息前缀对齐，`done` 跳过、`running` 重跑（非幂等步骤需用户确认）；每步绑定 `stepId` 的思考摘要进步骤时间线。

---

## 实施优先级

| 优先级 | 事项 | 理由 | 粗估 |
|---|---|---|---|
| P0 | 记忆归档 + 索引 + 检索（C2-1/2/3） | 迭代式数据丢失，越晚做丢得越多，且事后无法补 | 2-3 天 |
| P0 | 断点/checkpoint + pause 语义（C4-1/2） | 长任务现在等于"必须一次跑完" | 2 天 |
| P1 | 敏感度分级 + handoff + 自动模式门禁 + 审计（C1） | 安全边界，改动集中在 permissions 与新增 governance | 1-2 天 |
| P1 | 七阶段流水线 + locate 4 级 + 能力探测（C3） | 结构性改造，依赖 checkpoint | 3-5 天 |
| P2 | verify-step / verify-turn + 反幻觉阶梯 + UI 时间线（C3 尾 + C2-4 + C4-4） | 依赖前三项，体验层收口 | 2-3 天 |

依赖关系：P1 流水线必须建立在 P0 checkpoint 之上；P2 的反幻觉阶梯依赖 P0 的索引可用。

## 与新版 skill 的对应

四条约束已写成 SKILL.md v2/v3 的 §2 红线与 §13 对照表，每条都带"机器可判的验收标准"，避免落成口号：

- R1 → §6.4 权限与门禁、§7 审计格式
- R2 → §6.6 archive-first 压缩、§6.7 记忆层、§7 记忆目录与索引格式
- R3 → §6.8 七阶段流水线、§6.3 工具敏感度与 handoff
- R4 → §6.9 断点/追踪/中断语义、§7 checkpoint 与 trace 格式

## 补记(v3,同日)

工作区新增代码(变更追踪、右侧工具面、工作区预览、并发会话)已补进 skill v3(§5.16-18、§6.10-§6.11、M7),但要说明:它**只改善了"事后可审",没有改变本报告的判定**。

- 变更追踪(`meta.change` → `file-change` → `~/.sigma/changes/<sid>.json`)让"agent 改了什么"第一次可回看、可下载 patch,这是 C1-5「无审计」的一半解药(仅编辑维度),**权限决策与模式切换仍未落盘**。
- 右侧工具面的四项宿主能力(读工作区文件 / 开终端 / 内嵌预览 / 开外部浏览器)全部**只由用户点击触发**、不注册为工具:这是 C1 的正确姿势,可直接作为 R1「门在代码里」的样板。
- 并发会话(≤3)引入了新的串台风险面,已写成 §6.10 契约 + 铁律 18。
- C2(记忆归档)、C3(七阶段流水线)、C4(断点续跑)仍为空白,优先级不变。

## 实施进展(v4,同日,`iteration` 分支)

按 skill §8 落地 G1、G2 两个里程碑,实现顺序取"依赖优先"(门覆盖全部工具调用,压缩只在压缩发生时触发),与上文 P0 排序的差异已记入 skill 决策记录。

- **C1 部分闭合**:新增 `src/governance/{types,gate,command-risk,audit}.ts`,所有工具调用改为先过 `gate.judge` 四态判定(放行 / 询问 / 移交用户 / 拒绝);`bash` 等通用工具按命令内容二次升级敏感度,不可逆动作返回 handoff 且 `execute` 不被调用;`allow` 模式必须先有 `AutoModeGrant`(UI 二次确认,默认 30 分钟),`/permissions allow` 从"直接赋值"改为"发申请";权限决策与模式切换落 `~/.sigma/audit/YYYY-MM.jsonl`。仍缺:R1 要求的"工作区外写入硬拦"以外的通用 handoff UI 时间线(G4 的一部分)。
- **C2 闭合**:压缩改为 archive-first,原文先冻结到 `~/.sigma/memory/<sid>/NNNN-full.json` 再产带指针摘要,最后原子替换;没有 `MemoryStore` 时**不压缩**(宁可变长不销毁);新增 `memory_search`/`memory_read` 两个只读工具与提示词三条反幻觉硬指令(先查原文、查不到就问、摘要只作线索)。
- **C3 / C4 仍空白**:七阶段流水线、checkpoint/pause/resume、步骤时间线均未实现;`abort` 语义仍是"丢弃半截回复"。文档与界面不得声称支持断点续跑。
- 测试:新增 `governance/*.test.ts`(31 例)与 `memory/store.test.ts`(6 例),压缩测试改为断言 archive-first 顺序与失败不压缩;全量 233 例中 4 例为本机缺 bash 的既有环境性失败,无新增失败。
- 落点表见 skill §14。

## 实施进展(v5,2026-12-16,`iteration` 分支)

G3 落地,`iteration` 先 `git merge main`(fast-forward 到 `7110406`,带入 `ask_user` 多方案通道)再开发。skill 升至 v5。

- **C3 主体闭合**:新增 `src/pipeline/{types,brief,locate,checkpoint,trace,controller}.ts`。`TurnController` 管七阶段与步骤状态,`begin(userInput)` 产 `TurnPlan`(≤12 步,每步 `doneWhen` 必填),每阶段/步骤/工具写 trace。新增两个工具:`plan_write`(模型写计划与证据)、`locate_path`(四级定位,回 `level`+`candidates`+人话 `summary`)。系统提示词加"执行流水线"六条,模型不再徒手猜路径。**仍缺**:capability 探测的机器证据(目前只是提示词要求,没有 `capability` 阶段产物)、`resolveSuspended`(挂起项还不会在后续步骤被自动引用,只落 trace)。
- **C4 闭合**:`abort(sessionId?, mode)` 三态(pause/cancel/discard);pause 写 `~/.sigma/checkpoints/<sid>.json`(含 `plan` 快照,原子写)、步骤置 `waiting-user`、不推进阶段、不压缩;`resumeFromCheckpoint()` 走 `checkResume`(`messagesLength` 前缀 + `planHash`)后复用同一个 `continueTurn` 续跑,`done` 步骤不重跑;trace 落 `~/.sigma/traces/<sid>.jsonl`。桌面端 `StepTimeline.vue` 展示阶段/步骤/状态,`waiting-user` 时给"继续执行 / 放弃断点"两个按钮。**限定**:终端版(`src/cli/main.tsx`)仍是无流水线路径,Ctrl+C 只 `abort()`,不支持续跑。
- **仍未做(G4)**:`verify-step`(语法 + `doneWhen` 两层)、`verify-turn`(`TurnVerdict` 与原始 message 的 acceptance 逐条比对)、`escalate` 收口(目前"仍有幻觉交用户"只靠提示词 + `ask_user`,没有强制出口)。
- 测试:新增 `pipeline/{brief,locate,checkpoint,controller}.test.ts`(26 例)+ `loop.test.ts` 暂停与续跑 2 例;全量 289 例中 287 通过,2 例为本机缺 bash 的既有环境性失败,无新增失败。`typecheck` / `typecheck:desktop` / `lint` / `knip` 全绿。

## 实施进展(v6,2026-12-17,`iteration` 分支)

G4 落地:四条约束里剩下的"编辑前找可复用 / 编辑后校验 / 收尾比对 message / 兜底交用户"都从提示词变成了代码门。skill 升至 v6。

- **C1 补强(假完成门)**:`plan_write` 不能再把未校验的步骤标 `done`(直接抛错);校验类工具(`verify_step`/`verify_turn`/`find_capability`)一律 `readonly` + `reversible`,不触发权限弹窗,真正改文件的动作仍走 G1 的边界门。
- **C3 闭合**:新增 `src/pipeline/verify.ts`(语法 + `doneWhen` 两层、`TurnVerdict`)、`src/pipeline/capability.ts`(skill/工具/MCP 探针 + 中文 bigram 打分),`controller.resolveSuspended` 让挂起的输入在后续 `locate_path` 命中时自动接回。新增三工具:`verify_step`、`verify_turn`、`find_capability`。**仍未做**:能力探测结果不会自动写进步骤 `reused`(要模型自己写);CLI 不注册校验工具(依赖计划桥)。
- **C4 补 UI**:`turn-verdict` 事件进渲染层,`StepTimeline` 底部出结论条(缺 / 偏差 / 未验证逐条列出,`escalated` 标"需要你确认")。
- **反幻觉阶梯收口**:一级 `memory_search`/`memory_read`(G2)→ 二级 `find_capability` 复用 → 三级 `verify_step`/`verify_turn` 强制给证据 → 四级 `escalated` 交用户拍板。`escalate` 尚未做成独立事件,暂由 `verdict.escalated` 承载。
- 测试:新增 `verify.test.ts`(10 例)、`capability.test.ts`(5 例),`controller.test.ts` 补"未校验不许标 done"与"挂起接回"2 例;全量 306 例中 304 通过,2 例为本机缺 bash 的既有环境性失败。`typecheck` / `typecheck:desktop` / `lint` / `knip` 全绿。
- 落点表见 skill §14。

## 实施进展(v7,2026-12-17,`iteration` 分支)

G4 之后三条增量落地,治理层收口:四条约束在**终端与桌面两个宿主**上都成立。skill 升至 v7。

- **C4 补齐终端(此前的最大限定)**:`src/cli/main.tsx` 接整套流水线:`FileCheckpointStore(~/.sigma/checkpoints)`、`TurnController`(阶段变化打一行 `[流水线]`、结论逐条打印)、`FileTraceSink(~/.sigma/traces)`、`deps.lifecycle.shouldPause/onIteration`、`context.plan = pipeline`,并注册 `plan_write`/`verify_step`/`verify_turn`(此前只注册 `locate_path`/`find_capability`)。Ctrl-C 语义从"丢弃半截回复"改为"暂停":`onAbort` 先 `pipeline.requestPause('pause')` 再 `abort()`,`interrupted` 时 `settlePause()`(步骤置 `waiting-user` + 断点按当前消息长度落盘)。新增 `/continue`(别名 `/cont`):`load` → `checkResume(checkpoint, null, messages.length)` → `restore` → `continueTurn`(复用同一主循环,已完成步骤不重跑);`/continue discard` 清断点与暂停标记。桌面侧 `CommandContext.continueTurn` 只提示"点步骤面板继续执行",真续跑仍走 IPC。
- **反幻觉阶梯第 5 级可落地**:`EngineEvent` 新增独立 `{type:'escalate', sessionId, verdict}`,engine 在 `onVerdict` 里遇 `escalated` 同时发 `turn-verdict` 与 `escalate`;渲染层把 `escalate` 推进通知流("有 N 条结论模型无法自行确认,请你判断")。"仍有幻觉交用户"不再只是一条提示词。
- **C3 能力证据自动回填**:`find_capability` 命中 top1 就把 `reused`(`skill:`/`tool:`/`mcp:` 前缀)与 `evidence`(`find_capability:name(score)`)写进目标步骤,输出带 `recordedOn`。目标步骤选择顺序 `currentStepId` → `running` → `pending`,空计划或无命中一律不写(不造假证据)。
- 测试:新增 `src/tools/find-capability.test.ts`(2 例:命中自动回填、空命中不写假证据)、`commands/index.test.ts` 补 `/continue` 与 `/cont` 透传 1 例;全量 309 例中 307 通过,2 例为本机缺 bash 的既有环境性失败,无新增失败。`typecheck` / `typecheck:desktop` / `lint` / `knip` 全绿。
- 剩余可议项(未做,非阻断):能力探测不含外部 CLI(`which`);语法层仍只判 JSON/JS/shell,TS/Vue 回 `unavailable` 并要求模型跑项目命令。