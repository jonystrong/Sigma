---
name: build-personal-agent
description: 用 TypeScript 开发或扩展用户 personal agent(终端 REPL / Electron 桌面)的架构宪法。触发场景:创建自己的 agent、新增/修改工具、调整 agent loop、权限与受控边界、上下文压缩与长期记忆、任务执行流水线、断点续跑与链路追踪、并发会话、文件变更追踪与右侧工具面、子代理、hooks、MCP 接入、系统提示词组装,或咨询 agent 架构取舍。内置技术选型、目录蓝图、核心接口契约、里程碑顺序与避坑清单;v2 起把「受控边界 / 记忆不灭 / 流水线固定 / 断点可续」四条治理约束写成硬契约,v3 增补宿主面(并发会话、变更追踪、工具面与宿主能力边界),v4 落地 G1/G2,v5 落地 G3(七阶段流水线、四级定位、断点续跑、trace),v6 落地 G4(两层校验、诉求比对与升级、能力探测、挂起接回),v7 补齐终端版续跑入口、独立 escalate 事件与能力证据自动回填,每条附机器可判的验收标准。
---

# build-personal-agent:个人 Agent 工具开发指南(v7)

你的任务:协助用户用 TypeScript 开发一款**自己使用的 agent 工具**。本 skill 是这套工具的架构宪法——所有实现决策优先遵循这里的契约;用户明确提出不同选择时,以用户为准并记入文末「已确定的用户决策」。

设计出处:架构模式提炼自 claw-code(claude-code 净室重写)的验证实践,核心理念 **"内核纯净、边界适配、fail-honest"**;v2 在其上叠加**治理契约**,回答"这个 agent 凭什么不会越界、不会失忆、不会跑偏、不会一断就废";v3 补齐**宿主面**,回答"用户凭什么看得见、审得动、拦得住"。

## 0. 版本关系与裁决顺序

| 版本 | 覆盖范围 | 状态 |
|---|---|---|
| v1(本文 §1-§5 主体) | harness 骨架:loop / 工具 / 权限偏序 / 会话 / 压缩 / 提示词 / 子代理 / MCP | 已落地(M0-M6) |
| v2(§2、§6.3-§6.9、§7、§8 G1-G4、§13) | 治理层:受控边界、记忆归档、七阶段流水线、断点续跑 | 已落地(G1-G3) |
| v3(§4、§5.16-18、§6.10-§6.11、§7、§8 M7、§9.21-28) | 宿主面:并发会话、文件变更追踪、右侧工具面与宿主能力边界 | 已落地(M7) |
| v4(§0、§8 G1-G2、§9.29-32、§12、§14) | 治理层第一批落地记录:G1 边界门禁、G2 记忆归档(含实现落点与偏离说明) | 已落地(G1/G2) |
| v5(§6.8-§6.9 细化、§7 checkpoint.plan、§8 G3、§9.33-38、§12、§13、§14) | 治理层第二批落地记录:七阶段流水线状态机、四级定位、plan_write/locate_path、pause/resume/discard 三态、FileCheckpointStore/FileTraceSink、StepTimeline | 已落地(G3) |
| v6(§8 G4、§9.39-44、§10、§12、§13、§14) | 治理层第三批落地记录:verify_step 两层校验、verify_turn 诉求逐条比对、TurnVerdict 升级、find_capability 能力探测、resolveSuspended 挂起接回、"没校验不许标 done"的门 | 已落地(G4) |
| v7(§9.45-48、§10、§12、§13、§14) | 治理层收口:终端版流水线接线与 `/continue` 续跑、`escalate` 独立事件、`find_capability` 命中自动回填步骤 `reused`/`evidence` | 已落地(G4 后增量) |

**冲突裁决顺序**:用户当前明确指令 > §2 四条红线 > 本文其余契约 > 现有代码习惯。
红线不允许"这次是特殊情况"绕过;确实要改红线,先改本文并记入决策记录,再改代码。

实施顺序:G1 → G2 → G3 → G4 已完成(见 §14 落点表);v7 补齐了 §14 原先挂着的三条增量(终端续跑入口、独立 `escalate` 事件、能力证据自动回填),治理层四条红线在**终端与桌面两个宿主**上都有代码落点与验收测试。后续仍按需增量,不再拆里程碑。
**不要并行铺开**,治理层每一步都要能被测试证明。

---

## 1. 产品定位(先和用户对齐,不要跳过)

一款终端 REPL / 桌面端形态的个人 agent,服务四个场景:

| 场景 | 核心工具 |
|---|---|
| 日常开发 | bash、read/write/edit_file、glob/grep、git 辅助 |
| 日常工作 | todo 管理、笔记追加、提醒 |
| 学习 | node REPL 快速实验、web_fetch、web_search |
| 研究 | 网页/论文抓取转 markdown、长期笔记、子代理调研 |

**MVP 原则**:宁可先交付「3 个工具 + 稳定 loop + 会话恢复」,也不要一次铺开 18 个工具。工具数量增长时再引入延迟加载(§6.3 ToolSearch)。

开工前确认三件事(用户未说则用默认):① 产品名与命令名;② 模型接入方式(默认 Anthropic API key + 可配置 baseURL 网关);③ 权限默认模式(个人机器建议 `workspaceWrite`;`allow` 属全自动,必须走 §6.4 授权,不做默认值)。

---

## 2. 四条红线(治理契约,违反即返工)

这一节是 v2 的核心。每条红线都给出**定义**、**机器可判的判定标准**(能写成测试)与**反例**(看到就该拒收的实现)。

### R1 受控边界:敏感操作不经过模型的手

- **定义**:能力越大,越不能由模型自己按下按钮。凡属 `sensitive` / `irreversible` 的动作,要么进**询问门**(结构化、信息完整、可拒绝),要么**移交给用户执行**(handoff);全自动模式是一次**显式授权**,不是一个开关。
- **判定标准**:
  1. 全自动模式(`allow` / 全工具无确认)无法通过任何单步操作开启——只能由 UI 二次确认产生 `AutoModeGrant`(带作用域、到期时间、授予来源)。
  2. 模型侧不存在任何可修改权限、可创建 grant 的工具(权限不在 registry 里,不可被 tool_call 触达)。
  3. 未声明敏感度的工具按 `sensitive` 处理(不是按 reversible)。
  4. 每次 gate 决策(pass/ask/handoff/deny)都有审计记录,可在事后回答"当时谁在什么模式下放行了什么"。
- **反例**:`/permissions allow` 直接生效;下拉框切到"完全访问"弹都不弹;把"不要执行危险命令"写进 system prompt 就当约束成立;y/N 弹窗只显示命令前 200 字符。

### R2 记忆不灭:从上下文里移除的东西,盘上必须先有一份

- **定义**:压缩是**搬家**,不是删除。任何被移出上下文的原文,必须先无损落盘,再生成**能指回原文**的摘要;模型不确定时能顺着指针回查。
- **判定标准**:
  1. 压缩顺序固定为 `归档 → 摘要(带指针) → 原子替换 messages`,任一步失败则**放弃本次压缩**,上下文保持不变(fail-honest)。
  2. 归档文件存**原始消息块**,不存摘要、不截断、不改写。
  3. 摘要首行携带 `archive: <segmentId> · messages[<from>..<to>] · sha256:<8>`,可程序化解析。
  4. 存在 `memory_search` / `memory_read` 两个工具,且能从 segment 还原出原文。
  5. 反幻觉是**阶梯**而不是口号:上下文 → 摘要 → 回查原文 → 工具实测 → 问用户;每一级都要在链路里留下 `evidence`。
- **反例**:压完直接覆盖会话文件;摘要是一段自由文本、无 id 无区间;记忆只能"追加"不能"检索";模型自己也说"我记得你之前提过……"却没有任何回查记录。

### R3 流水线固定:每个任务都走同一套阶段,顺序不可换

- **定义**:用户消息不是直接丢给模型自由发挥,而是先**成型**(摘要 + 验收条件),再**拆步**,再**定位**,再**找现成能力**,再**动手**,再**逐步校验**,最后**对照原始诉求验收**。
- **判定标准**:
  1. `Phase` 状态机严格单调推进:`ingest → plan → locate → capability → act → verify-step → verify-turn`,不允许跳阶(空阶段可以立即通过,但必须留痕)。
  2. 每个步骤有非空 `doneWhen`,且 `verify-step` 必须逐条核对,不能只判断"工具没报错"。
  3. 定位失败**不等于任务失败**:`suspended` + 继续下一步;后续任一步命中该描述时用 `resolve_suspended` 引用执行。禁止编造路径。
  4. 动手前必须留一条 capability 探测结论(复用了什么 / 为什么没有可复用项)。
  5. `verify-turn` 必须能产出 `unverified` 列表;有 `unverified` 时不得使用"已完成"表述。
- **反例**:模型上来就 `write_file`;locate 阶段直接全盘 grep 当定位;步骤失败就整体放弃;跑完只说"已经帮你改好了",没有对照原始要求。

### R4 断点可续:进程被杀,任务不死

- **定义**:执行的每一个状态都必须可序列化、可原子落盘、可被外部读取。中断默认是**暂停**(保留断点),不是销毁。
- **判定标准**:
  1. 用户中断默认走 `pause`:停在两次工具调用之间的安全边界,写 checkpoint + 半截产出,状态置 `waiting-user`。
  2. 杀掉进程重启后,能从 checkpoint 续跑;恢复前校验 `planHash` 与消息前缀对齐,不齐则拒绝自动续跑并说明原因。
  3. 每个阶段、每个步骤的开始/结束/失败/挂起,都有 append-only trace 记录(含 `seq`、`ts`、`stepId`)。
  4. 每步有绑定 `stepId` 的思考摘要(≤3 句)呈现给用户,可在 UI 展开;思考不进最终回答正文。
  5. `done` 的步骤恢复时跳过;`running` 的重跑前,非幂等步骤必须用户确认。
- **反例**:中断即"本轮未完成的回复已丢弃";断点只活在内存 `AbortController` 里;`TurnSummary` 只有 token 数;思考流式输出但不知道属于哪一步。

---

## 3. 技术选型(默认栈,用户可覆盖)

```
Node.js ≥ 20(推荐 22)+ TypeScript 5.x/6.x + ESM
模型接入: @anthropic-ai/sdk(流式 + tool use;baseURL 可换网关)
输入校验: zod(单一来源:推导 JSON Schema 给 API + 运行时校验 + 类型推导)
  - zod v4 原生 z.toJSONSchema();v3 用 zod-to-json-schema
CLI: Ink(React)渲染;桌面端 Electron + Vue(v1 已采用)
子进程: node:child_process(spawn,注意 Windows shell 差异)
测试: vitest;进程外壳: tsx 或编译后 node
存储: JSON 文件,~/.<产品名>/ (sessions/ memory/ traces/ checkpoints/ audit/ credentials.json todos.json)
MCP(后期): @modelcontextprotocol/sdk 的 stdio client
```

**依赖纪律**:每加一个依赖先问"能否 20 行手写解决?"。禁止引入框架级 agent SDK(copilotkit/langchain 等)——这个项目的目的就是自己掌握 harness。

---

## 4. 目录蓝图

```
src/
├── core/            # ★ agent loop,纯编排,零直接 IO
│   ├── types.ts     #    AgentEvent / AgentMessage / ContentBlock / TurnSummary
│   ├── ports.ts     #    ★ v2 新增:注入接口(TraceSink/CheckpointStore/MemoryStore/Gate/Clock)
│   ├── loop.ts      #    runTurn(session, deps) —— 七阶段编排都在这里,但不碰 IO
│   └── usage.ts     #    UsageTracker(含 fromSession 恢复)
├── model/           # ModelClient 接口 + 实现(anthropic.ts / mock.ts)
├── agent/           # ★ v3:宿主无关接口层 —— AgentEngine 契约、并发会话 runner、变更聚合(mergeFileChange)
├── tools/           # 工具注册表 + 一文件一工具(+ requiredPermission / sensitivity)
├── permissions/     # 三档偏序 + 纯函数 authorize + prompter 接口
├── governance/      # ★ v2:敏感度分级、handoff、AutoModeGrant、审计 sink
├── memory/          # ★ v2:归档、索引、摘要指针、检索
├── pipeline/        # ★ v2:brief / plan / locate / capability / verify
├── trace/           # ★ v2:trace writer + checkpoint 原子读写
├── session/         # Session 模型 + 严格校验加载 + 原子写盘
├── compaction/      # 阈值判断 + Summarizer 接口(压缩改为 archive-first)
├── prompts/         # 系统提示词组装 + AGENTS.md/CLAUDE.md 祖先链发现
├── commands/        # 斜杠命令规格表(单一来源)+ 解析
├── hooks/           # Pre/PostToolUse:TS 函数 + 可选 shell 命令(退出码协议)
├── subagent/        # spawnSubagent:受限工具子集、独立会话、禁递归
└── cli/             # REPL、流式渲染(安全边界)、权限 y/N、handoff 卡片、步骤时间线
```

**新增层的铁律**:`governance/ memory/ pipeline/ trace/` 的实现**不得被 `core/` import**。core 只认 `core/ports.ts` 里的接口,实现由宿主(engine/cli)注入。否则「内核纯净」当场破产,loop 的全量 mock 测试也就没法写了。

**宿主面(v3)的目录约定**:`agent/` 是宿主无关的接口层,CLI 与 Electron 都是它的宿主;渲染层结构固定为四区——顶栏、左侧会话栏、中间对话列、右侧工具面。任何"给用户看的东西"都放在这四区里,不要另开第五套布局。

---

## 5. 核心铁律(违反即返工)

1. **内核纯净**:`core/loop.ts` 不 import 任何 HTTP/终端/文件系统模块。它只依赖注入进来的接口(`ModelClient`/`ToolRegistry`/`PermissionPolicy`/`PermissionPrompter`/`Gate`/`TraceSink`/`CheckpointStore`/`MemoryStore`),UI 副作用只通过 `onEvent` 回调流出。回报:loop 可以用 mock 做全量单元测试,同一个循环同时服务交互模式与 JSON 输出模式。
2. **事件流单一表达**:模型产出统一为 `AgentEvent` 联合类型,渲染层订阅事件而非轮询;文本增量渲染与结构化消息重组消费同一个事件流。
3. **工具 schema 单一来源**:zod schema 同时生成 API 的 JSON Schema、运行时校验和 TS 类型。禁止手写两份。
4. **权限是纯函数**:authorize 只做偏序比较 + 可选 prompter,无 IO、无状态,表格驱动测试全覆盖。
5. **会话可恢复优先**:usage 内嵌在每条 assistant 消息上持久化;恢复会话时从消息重建 UsageTracker——保证 auto-compact 阈值跨会话仍然正确。
6. **保守默认**:未注册/未声明敏感度的工具默认最高档;会话加载严格校验(未知字段/角色一律报错);写盘一律 tmp+rename 原子替换。
7. **fail-honest**:沙箱/网络/工具降级时,如实返回结构化的降级原因(如 `fallbackReason`),不假装成功。
8. **子代理禁递归**:所有子代理的工具子集一律剔除 Agent 工具本身;轮数上限(32);独立会话;结果以 tool_result 回到主循环。
9. **命令单一来源**:斜杠命令的名称/参数/帮助文本/补全候选全部从一张规格表生成。
10. **行为变更必带测试**:改 loop/权限/持久化/压缩/流水线,先写或改测试;`typecheck && lint && test` 全绿才算完成。
11. **归档先于遗忘(R2)**:任何 `messages` 的结构性收缩,前置条件必须是归档成功;压缩失败宁可这轮不压。
12. **门在代码里,不在提示词里(R1)**:提示词里的"不要做 X"是给模型的建议,不是约束;约束必须是 gate 的一个分支 + 一条测试。
13. **断点即状态(R4)**:凡是"下次还要接着干"的东西,必须能序列化、能原子写、能在重启后读回来。
14. **不确定就降级为提问(R2)**:`UNKNOWN` 是合法答案,"大概/应该"不是。查过记忆、查过文件仍不确定,就带证据去问用户,并把它记进决策记录。
15. **复用先于新建(R3)**:动手写新东西前先问"本地有没有 skill / 工具 / 第三方 CLI 能直接干";没有要留下理由,不能默默重造。
16. **meta 只进 UI,不进上下文**:工具在 `ToolResult.meta` 里回报的展示数据(尤其 `FileChange` 的 `before`/`after` 全文)只走事件流到渲染层,**永不写入 `messages`**。一次编辑 = 两份全文,进上下文等于自杀。
17. **宿主能力是用户的手,不是模型的手(v3)**:开终端、开外部浏览器、读工作区任意文件、内嵌 webview 这类能力只能由用户在 UI 上显式触发;不得注册成 agent 工具,不得让模型经 IPC/工具间接触达。
18. **会话级状态必须带 sessionId(v3)**:并发会话下"当前"只是视图概念,不是数据归属。事件、缓存、落盘、变更记录、权限请求少了 sessionId 就会串台;`notice` 是唯一允许全局的事件。

---

## 6. 核心接口契约(实现时照此签名,可微调不可换语义)

### 6.1 事件与消息

```ts
// src/core/types.ts
export type TokenUsage = {
  inputTokens: number; outputTokens: number;
  cacheReadTokens?: number; cacheCreationTokens?: number;
};

export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string; stepId?: string }   // v2:思考归属步骤
  | { type: "signature_delta"; signature: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; name: string; isError: boolean; durationMs: number; preview?: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "message_stop" }
  // v2 治理事件
  | { type: "phase"; phase: Phase; stepId?: string }
  | { type: "step"; stepId: string; status: StepStatus; note?: string }
  | { type: "handoff"; stepId?: string; handoff: Handoff }
  | { type: "checkpoint"; turnId: string; path: string }
  // v7 实现形态:escalate 承载整份判定,渲染层据此提示"有 N 条结论需要你判断"
  | { type: "escalate"; sessionId: string; verdict: TurnVerdict };

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; signature?: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; output: string; isError: boolean };

export type AgentMessage = {
  role: "user" | "assistant" | "system";
  content: ContentBlock[];
  usage?: TokenUsage;          // ★ 内嵌,恢复会话的根据
};

export type TurnSummary = {
  turnId: string;
  iterations: number;
  usage: TokenUsage;
  autoCompacted: boolean;
  phases: Phase[];             // v2:本轮实际走过的阶段(留痕,便于断言)
  steps: { done: number; failed: number; suspended: number; skipped: number };
  verdict?: TurnVerdict;       // v2:与原始诉求的比对结果
  stoppedReason?: "max_turns" | "paused" | "cancelled";
};
```

**事件纪律**:凡是"用户需要看见状态"的东西,都要有事件;凡是"重启后还要用"的东西,都要有落盘。只 emit 不落盘 = 事后不可查;只落盘不 emit = 用户看不见。

**展示数据走 meta(v3)**:`tool_result` 事件除 `output`(给模型)之外可携带可选 `meta`(给 UI),例如写入类工具回报 `meta.change: FileChange`。两条通路必须分开:模型看 `output`,`messages` 里只留 `output`;渲染层看 `meta`,用完即弃。校验规则是"宁缺勿脏"——`meta` 结构不合契约就整体忽略。

### 6.2 模型客户端

```ts
// src/model/types.ts
export interface ModelRequest {
  model: string; system: string;
  messages: AgentMessage[];
  tools: Array<{ name: string; description: string; inputSchema: object }>;
  maxTokens: number;
}
export interface ModelClient {
  /** 返回事件流;必须在结尾产出 message_stop,否则视为传输错误 */
  stream(req: ModelRequest): AsyncIterable<AgentEvent>;
}
```

Anthropic 适配要点:`client.messages.stream()` 逐事件转发 text_delta 给 UI;`await stream.finalMessage()` 取完整块,产出 `tool_use`/`usage`/`message_stop`。「流式给眼睛、终态给逻辑」双轨先这样写。Mock 客户端 `new MockModelClient([...脚本])` 必须 M0 就有——loop 的全部测试都靠它,不碰网络。

### 6.3 工具(含敏感度与 handoff)

```ts
// src/tools/types.ts
export type ToolContext = { cwd: string; signal?: AbortSignal; env: Record<string, string> };

/** 敏感度:决定这个动作能不能由模型按下按钮 */
export type Sensitivity = "reversible" | "sensitive" | "irreversible";

export type ToolResult = {
  output: string;
  isError?: boolean;
  meta?: Record<string, unknown>;
  handoff?: Handoff;          // ★ v2:本动作不由我执行,交给用户
};

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  requiredPermission: PermissionMode;
  sensitivity?: Sensitivity;  // 缺省按 "sensitive" 处理(保守)
  execute(input: z.infer<S>, ctx: ToolContext): Promise<ToolResult>;
}
```

**敏感度分级参考**(写进每个工具的 `sensitivity`,不要靠名字猜):

| 级别 | 典型动作 | 裁决 |
|---|---|---|
| `reversible` | 读文件、glob/grep、web 只读、todo 查 | 模式允许即执行 |
| `sensitive` | 工作区内写/改、装依赖、git add/commit、调外部 API 有副作用 | 进询问门,摘要给全文 |
| `irreversible` | 删除、`rm -rf`、`git push --force`/`reset --hard`、`curl \| bash`、数据库写、生产部署、对外发消息、覆盖未备份文件 | **默认 handoff 给用户执行**,或双重确认 |

**新工具检查单**:① zod schema + 描述含正反例;② `requiredPermission` 与 `sensitivity` 都标对;③ 超时与中断(signal);④ 错误返回结构化 `isError` 而非 throw;⑤ 输出截断保护(注明"已截断");⑥ registry 注册 + 单测;⑦ 若权限收窄模式下应被拦,补一条 authorize 测试;⑧ 若属 irreversible,补一条"必须 handoff"的测试。

### 6.4 权限与门禁(R1)

保留 v1 的偏序与纯函数骨架,在其前面加一层 **Gate**:

```ts
// src/permissions/types.ts(不变)
export const PERMISSION_ORDER = { readonly: 1, workspaceWrite: 2, dangerFullAccess: 3, prompt: 4, allow: 5 } as const;
export type PermissionMode = keyof typeof PERMISSION_ORDER;

// src/governance/types.ts(★ v2)
export interface Handoff {
  command: string;     // 完整可复制,不截断
  cwd: string;
  why: string;         // 为什么必须你来执行
  expected: string;    // 跑完应该看到什么(便于用户回报)
  risk: Sensitivity;
}

export interface AutoModeGrant {
  scope: "turn" | "session" | "tool";
  tools?: string[];            // 限定放行的工具集;空 = 全部
  expiresAt?: string;          // 到期自动降级,默认 15 分钟
  grantedBy: "ui-confirm";     // 只允许 UI 二次确认产生,不接受斜杠命令/模型
  reason: string;
}

export type GateVerdict =
  | { action: "run" }
  | { action: "ask"; request: PermissionRequest }
  | { action: "handoff"; handoff: Handoff }
  | { action: "deny"; reason: string };

export interface Gate {
  /** 纯函数:模式 + 授权 + 工具敏感度 + 命令内容 → 放行/询问/移交/拒绝 */
  judge(input: { tool: string; input: unknown; sensitivity: Sensitivity }): GateVerdict;
}

export interface AuditSink {
  record(event: {
    ts: string; kind: "permission" | "grant" | "handoff" | "tool" | "mode";
    tool?: string; sensitivity?: Sensitivity; decision?: string;
    mode?: PermissionMode; stepId?: string; inputDigest?: string;
  }): Promise<void>;
}
```

**判定语义(必须在 `judge` 里固定,不靠提示词)**:

1. `irreversible` → 无有效 grant 时**一律 handoff**;有 grant 时仍要求一次确认(不可完全静默)。
2. `sensitive` → 无 grant 时进询问门;有覆盖该工具的 grant 时放行并记审计。
3. `reversible` → 按偏序比较放行/拒绝。
4. `allow` 模式**不再是"跳过一切"**,而是"只在有效 grant 范围内跳过询问";无 grant 的 `allow` 等价于 `prompt`。
5. 拒绝记忆:同一回合内被拒绝的同一 `(tool, inputDigest)` 再次调用 → 直接 deny,不再弹窗。
6. 询问门必须展示**完整内容**:长文本折叠成可展开块,不能截断成 200 字符摘要。
7. 模式切换与 grant 授予/回收,写 `audit/YYYY-MM.jsonl`。

**开启全自动的唯一入口**:UI 上的"开启完整访问"→ 二次确认对话框(列出将放行的工具与风险 + 默认 15 分钟到期)→ 产生 `AutoModeGrant` → 引擎收到 grant 才切换到 `allow`。斜杠命令 `/permissions allow` 只能**唤起这个对话框**,不能直接写模式。

### 6.5 主循环(七阶段编排)

```ts
// src/core/loop.ts
export interface TurnDeps {
  model: ModelClient; modelId: string; system: string; maxTokens: number;
  tools: ToolRegistry;
  permissions: PermissionPolicy;
  usage: UsageTracker;
  context: ToolContext;
  prompter?: PermissionPrompter;
  hooks?: HookRunner;
  gate: Gate;                    // ★ v2
  memory: MemoryStore;           // ★ v2
  checkpoint: CheckpointStore;   // ★ v2
  trace: TraceSink;              // ★ v2
  onEvent?: (e: AgentEvent) => void;
  maxTurns?: number;             // 默认 Number.MAX_SAFE_INTEGER;子代理 32
  autoCompact?: CompactionConfig;
}

export async function runTurn(session: Session, userInput: string, deps: TurnDeps): Promise<TurnSummary>;
```

循环体语义:进 `ingest` 生成 brief(有阻塞性歧义先问)→ `plan` 出步骤 → 逐阶段推进;`act` 阶段每个 tool_use 依次 `gate.judge` → `handoff`/`deny` 产出结构化 tool_result;`run` 时 pre-hook → 执行 → post-hook → push tool_result;每次阶段/步骤变化都 `trace.record` + `checkpoint.save`(节流:步骤边界必写,步骤内可按 N 秒写)→ 每步过 `verify-step` → 全部完成后 `verify-turn` → `maybeAutoCompact()`。

### 6.6 会话 / 压缩 / 系统提示词(压缩改为 archive-first)

- **Session**:`save()` 原子写(tmp+rename);`load()` 严格校验,带 `version` 字段留迁移余地;文件放 `~/.<产品名>/sessions/<ts>.json`。
- **Compaction**:接口化 `Summarizer { summarize(messages, segment): Promise<string> }`。**顺序不可换**:

```ts
// 1) 先归档:原文无损落盘,拿到 segment(含 id / range / sha256)
const segment = await memory.archive(session.id, session.messages.slice(0, boundary), 0, boundary);
// 2) 再摘要:摘要首行必须携带指针
const summary = await summarizer.summarize(old, segment);
// 3) 最后原子替换;前两步任一抛错 → 整轮跳过压缩,上下文不动
session.messages = [{ role: "system", content: [{ type: "text", text: continueHeader(segment, summary) }] }, ...kept];
```

  **两个阈值条件(消息数 & token)都满足才压**,防止小会话被误压;切点只落"纯文本 user 消息",保证保留侧对 API 仍是合法前缀。
- **摘要正文分节**(缺节即为不合格摘要):`目标` / `已决事项与理由` / `涉及文件与改动` / `未完成与下一步` / `明确未验证(UNKNOWN)`。
- **Prompts**:静态节(身份/任务规范/安全注意)→ `__DYNAMIC_BOUNDARY__` → 动态节(OS/cwd/日期/git 快照/AGENTS.md 或 CLAUDE.md 内容/已加载工具清单/**记忆索引摘要**)。指令文件发现:从 cwd 沿祖先链向上收集 `AGENTS.md`、`CLAUDE.md`,根优先,内容 hash 去重,单文件截断 4000 字符、总量 12000。
- **系统提示词里必须写死的三条**:① 不确定先回查记忆再回答;② 敏感动作走 handoff 不要自己跑;③ 声明完成前必须对照原始诉求核对,`unverified` 要明说。

### 6.7 记忆层(R2)

```ts
// src/memory/types.ts
export interface ArchiveSegment {
  id: string;                    // `${sessionId}#${seq}`(seq 4 位,便于人读)
  sessionId: string;
  seq: number;
  messageRange: [number, number];
  sha256: string;
  createdAt: string;
  topic: string;                 // 一句话主题,进 INDEX.md
  rawPath: string;               // memory/<sessionId>/0001-full.json
  summaryPath: string;           // memory/<sessionId>/0001-summary.md
}

export interface MemoryHit {
  segmentId: string;
  range: [number, number];
  score: number;
  snippet: string;
}

export interface MemoryStore {
  archive(sessionId: string, messages: AgentMessage[], from: number, to: number): Promise<ArchiveSegment>;
  index(): Promise<ArchiveSegment[]>;
  search(query: string, opts?: { limit?: number; sessionId?: string }): Promise<MemoryHit[]>;
  read(segmentId: string, range?: [number, number]): Promise<AgentMessage[]>;
}
```

- 检索是**关键词 + 子串**起步即可(个人 agent 不需要向量库),`limit` 默认 5、单条 snippet ≤ 400 字符——回查本身不能把上下文再撑爆。
- `memory_read` 必须截断(单次 ≤ 30000 字符)并标注;取回的内容进上下文时附 `[来自记忆段 0003 · messages[40..118]]`。
- **反幻觉阶梯(写进 system prompt + 代码留痕)**:

| 级 | 动作 | 留痕 |
|---|---|---|
| 1 | 当前上下文里找 | — |
| 2 | 读压缩摘要(带指针) | — |
| 3 | `memory_search` → `memory_read` 回查原文 | `evidence: segment 0003` |
| 4 | 读文件 / git / 工具实测交叉验证 | `evidence: 工具调用 id` |
| 5 | 仍不确定 → `escalate`(问题 + 已查证据 + 候选答案) | 用户裁决写入决策记录 |

第 5 级是**兜底**,不是退路:能查而不查直接问用户,视为偷懒;查完了还装懂,视为幻觉。

### 6.8 执行流水线(R3)

```ts
// src/pipeline/types.ts
export type Phase = "ingest" | "plan" | "locate" | "capability" | "act" | "verify-step" | "verify-turn";
export type StepStatus = "pending" | "running" | "waiting-user" | "done" | "failed" | "suspended" | "skipped";

export interface TaskBrief {
  goal: string;
  constraints: string[];
  inputs: Array<{ kind: "path" | "url" | "text" | "attachment"; value: string }>;
  acceptance: string[];        // 从用户 message 提炼,后面 verify-turn 逐条对
  ambiguities: string[];       // 非空且阻塞 → 先问,不猜
}

export interface PlanStep {
  id: string;                  // "s1".."sN"
  title: string;
  intent: string;              // 这步要达成什么
  doneWhen: string[];          // 可逐条核对的验收条件,非空
  inputs: string[];
  risk: Sensitivity;
  status: StepStatus;
  reused?: string;             // 复用的 skill / 工具 / CLI
  suspended?: { reason: "input_not_found" | "blocked_by_user"; candidates: LocateCandidate[] };
  evidence: string[];          // 工具调用 id / 文件行号 / 校验输出
}

export interface TurnPlan {
  turnId: string; brief: TaskBrief; steps: PlanStep[];
  phase: Phase; currentStepId?: string;
}
```

| 阶段 | 输入 | 输出 | 硬性检查 | 失败处理 |
|---|---|---|---|---|
| ingest | 用户 message + 附件 | `TaskBrief` | `acceptance` 非空;阻塞性歧义 ≤3 问 | 歧义阻塞 → 只问不做 |
| plan | brief | `steps[]` | 每步 `doneWhen` 非空;步骤 ≤12 | 超 12 步 → 合轮,不硬塞 |
| locate | 每步 `inputs` | `LocateResult` 或 `suspended` | 4 级 fallback 不许跳级;候选与分数必须留痕 | 全未命中 → `suspended`,**继续下一步** |
| capability | 待做的编辑/执行 | `reused` 或"无可复用"理由 | 顺序:本地 skill → 已注册工具 → 延迟工具 → MCP → 外部 CLI(`which`) | 探测失败 ≠ 阻断,记录后可自建 |
| act | 步骤意图 | 工具调用 + 产出 | 每次写/执行过 §6.4 gate;改动最小化 | handoff / deny → 转 `waiting-user` |
| verify-step | 本步产出 | 通过 / 不通过 | ① 语法/类型 ② `doneWhen` 逐条 | 修复 ≤2 轮 → `escalate` |
| verify-turn | 全部步骤 | `TurnVerdict` | `acceptance` 逐条比对 | 有 `unverified` → 明说,不许宣称完成 |

**locate 的 4 级 fallback(固定策略,不许用"全盘 grep"代替定位)**:

```ts
export interface LocateCandidate { path: string; score: number; why: string }
export interface LocateResult { found: boolean; path?: string; level: 1 | 2 | 3 | 4; candidates: LocateCandidate[] }
```

1. 用户显式给出的路径/附件 → 直接读(不存在则记一条 `missing` 候选,进第 2 级)。
2. 扫**最外层目录**(深度 1),按"命名相似度"给候选打分,命中即递归进入找目标文件。
   相似度 = token 交集 0.6 + 编辑距离 0.3 + 同义词表 0.1;`score ≥ 0.5` 才算候选,取 top 3 依次试。
3. 仍未命中 → 扩到 cwd 全树 + `memory.search` 里的历史提及路径。
4. 全未命中 → `status = "suspended"`,写 `candidates` 全量报告;**继续执行下一步骤**。后续任一步骤的描述命中了该挂起项 → `resolveSuspended(stepId, path)` 直接引用执行(记为 `reused`)。

**verify-step 的语言相关校验**(选最小可用集,不要为此引入重型依赖):TS/JS → `tsc --noEmit` / `node --check` / `eslint`;JSON → `JSON.parse`;Python → `python -m py_compile`;Markdown/配置 → 结构规则(必填节、frontmatter 可解析)。校验命令本身走 `reversible` 工具。

**verify-turn**:

```ts
export interface TurnVerdict {
  done: string[];        // 对上了的 acceptance
  missing: string[];     // 完全没做的
  deviations: string[];  // 做了但和诉求不一致
  unverified: string[];  // 声称做了但无证据
}
```

### 6.9 追踪 / 断点 / 中断语义(R4)

```ts
// src/pipeline/trace.ts(实际落点;v5 按实现校正)
interface TraceEvent {
  seq: number; ts: string; sessionId: string; turnId: string;
  phase: Phase; stepId?: string;
  kind: "phase" | "step" | "tool" | "gate" | "handoff" | "memory" | "verify" | "thinking";
  status?: StepStatus;
  payload?: unknown;      // 结构化,不许塞整段 tool 输出
}

export interface Checkpoint {
  version: 1;
  sessionId: string; turnId: string;
  phase: Phase; stepId?: string;
  messagesLength: number;              // 恢复对齐:必须是当前 messages 的前缀长度
  planHash: string;                    // plan 结构 hash,防"计划换了还续跑"
  plan?: TurnPlan;                     // v5:续跑要复原步骤状态,hash 不够
  partial?: { stepId: string; text: string };   // 暂停时的半截产出
  createdAt: string;
}

export type InterruptMode = "pause" | "cancel" | "discard";

// AgentEngine 接口变化(实际签名带可选 sessionId)
abort(sessionId?: string, mode?: InterruptMode): void;         // 默认 "pause"
resumeFromCheckpoint(sessionId?: string): Promise<SendMessageResult>;
listCheckpoints(): Promise<Checkpoint[]>;
```

- **pause(默认)**:置 abort 标记 → 在下一个安全边界(两次工具调用之间)停下 → 写 checkpoint + `partial` → 步骤置 `waiting-user`、**不推进阶段**、**不做 autoCompact** → 半截文本标 `partial: true` 保留但不再流式。用户说"继续" → `resumeFromCheckpoint()`(`restore` 把 `waiting-user` 回置 `running`)。
- **cancel**:`closeOpenSteps()` + 推进阶段 + 保留全部证据与 trace + 留断点,不自动续跑(用户仍可手动 resume)。
- **discard**:v1 行为(丢弃半截内容)+ 删断点,**仅在用户显式要求时使用**。
- 恢复校验(`checkResume`):① `messagesLength` 比当前大 → 必须重跑(模型上下文已不可信);② `messagesLength` 不等 → 从当前上下文继续;③ `planHash` 不一致 → 重跑。不满足自动续跑条件时,输出差异让用户选"从断点重跑 / 从当前上下文继续 / 放弃"。
- 重跑幂等:`done` 跳过;`running` 重跑前若该步含 `irreversible` 动作,必须用户确认。

### 6.10 并发会话契约(v3)

引擎同时托管多个会话(上限 `MAX_CONCURRENT_SESSIONS = 3`);`sendMessage` 只作用于当前聚焦会话,超出上限返回 `limitReached` 并提示。

```ts
export const MAX_CONCURRENT_SESSIONS = 3

// 会话级事件都带 sessionId;notice 是唯一全局事件
type SessionScopedEvent =
  | { type: 'focus-changed'; sessionId: string }        // 视图切换,不影响后台运行
  | { type: 'running-sessions'; sessionIds: string[] }  // 并发上限提示 / 侧栏运行标记

abort: (sessionId?: string) => void                     // 默认当前会话
runningSessions: () => string[]
```

- **一会话一 runner**:session / deps / usage / AbortController / permissioner / 变更缓存全部按会话隔离;`activeId` 只决定"用户正在看哪个",绝不决定数据归属。
- **事件必须带 sessionId**(`notice` 除外)。新增会话级事件忘了带 → 用户的 A 会话输出出现在 B 会话,这是最难查的一类 bug。
- **全局配置变更要广播**:切模型、换权限模式、改凭证、启停模型入口,必须遍历全部 runner 生效。只改 active = 后台会话用旧配置静默跑完,用户完全不知情。
- **结构性操作只在空闲会话上做**:撤回/分叉/删除前先 `ensureIdle`,运行中直接拒绝并提示,不排队、不静默丢弃。

### 6.11 变更追踪与工具面(v3)

**为什么要有**:R1 的"可审计"在 UI 上的落点,就是让用户一眼看到 agent 到底改了哪些文件、改了几行。变更记录是审计证据的可视化,不是锦上添花。

**数据流(单向,不允许反向)**:

```
写入类工具 execute
  └─ 抓 before(写前读原文;读失败视作新建) → 返回 meta.change = { path, before, after, status }
      └─ loop: runToolUse 返回 { block, meta },meta 挂到 tool_result 事件(不进 messages)
          └─ engine: 严格校验 meta.change → 按文件聚合 → 落盘 ~/.sigma/changes/<sessionId>.json → emit file-change
              └─ renderer: 复用同一个 mergeFileChange 入缓存 → 对话内 diff 徽标 + 工具栏 diff 标签
```

```ts
// src/core/types.ts —— 只用于 UI,永不进模型上下文
export type FileChangeStatus = 'created' | 'modified' | 'deleted'
export interface FileChange { path: string; before: string; after: string; status: FileChangeStatus }

// src/agent/types.ts —— 持久化记录(重启后仍可回看 diff)
export interface FileChangeRecord extends FileChange {
  id: string; sessionId: string; toolUseId: string; at: number
}

// src/agent/file-changes.ts —— 聚合规则单一来源,引擎与渲染层共用
export function mergeFileChange(
  records: FileChangeRecord[], sessionId: string, toolUseId: string, change: FileChange, at: number,
): FileChangeRecord   // 同一 path 只留一条;before 取最早、after 取最新;created 不被后续 modified 覆盖;id = sessionId + path
```

- **合并逻辑必须同源**:引擎侧聚合与渲染层聚合 import 同一个 `mergeFileChange`。各写一份 = 两边 diff 起点不一致,用户看到的和盘上的对不上。
- **容量与降级**:每会话最多 200 条(超出丢最旧);落盘失败只发警告,**不阻塞回合**——可见性是附加能力,不能成为失败源。
- **meta 校验**:取 `meta.change` 前先做结构校验(三个字符串 + 三个枚举值),脏数据整体忽略。UI 不该信任工具回报。
- **工具面标签模型**:`home / browser / files / changes / diff / file`;标签状态全局持有,切会话、折叠工具栏都不销毁;全屏只隐藏左右栏,标签原样保留。
- **工作区文件树与预览**:节点 ≤800、深度 ≤6,跳过 `node_modules/.git/out/release/dist/build/coverage/.cache`;预览正文截断 200000 字符;二进制只给提示不给正文。
- **宿主能力边界(铁律 17 的落地)**:

| 能力 | 触发者 | 守卫 |
|---|---|---|
| 读工作区文件 | 用户点树节点 | host 侧 `insideWorkspace()` 词法校验,越界抛错 |
| 打开终端 | 用户点按钮 | 只允许当前 cwd;spawn 失败回退到打开目录 |
| 内嵌网页预览 | 用户输地址/点预览 | `webview` 仅允许 `http/https/file`;`window.open` 一律 deny 并外跳系统浏览器 |
| 打开外部浏览器 | 用户点按钮 | `shell.openExternal`,不接受任意协议 |

上述四项**都不得注册进 ToolRegistry**。一旦变成工具,模型就能在用户没点按钮的情况下开终端、读文件,门就废了。

---

## 7. 落盘格式

```
~/.sigma/
├── config.json / credentials.json / todos.json / mcp.json      # v1
├── sessions/<sessionId>.json                                   # v1:当前上下文(压缩后的活体)
├── memory/                                                     # ★ R2
│   ├── index.json                  # 机器索引:segment 列表
│   ├── INDEX.md                    # 人读目录(也喂给模型)
│   └── <sessionId>/
│       ├── 0001-full.json          # 原始消息,无损,只追加不改写
│       └── 0001-summary.md         # 摘要,首行带指针
├── changes/<sessionId>.json        # ★ v3:文件变更记录(按 path 聚合,≤200 条,删除会话连带删除)
├── traces/<sessionId>.jsonl        # ★ R4:append-only
├── checkpoints/<sessionId>.json    # ★ R4:原子写
└── audit/2026-12.jsonl             # ★ R1:append-only
```

`0001-summary.md` 首行格式(必须能被正则解析):

```
archive: <sessionId>#0001 · messages[0..118] · sha256:9f3a1c2e
```

`checkpoints/<sessionId>.json` 示例:

```json
{
  "version": 1,
  "sessionId": "…",
  "turnId": "t-7",
  "phase": "act",
  "stepId": "s3",
  "messagesLength": 42,
  "planHash": "b31c…",
  "plan": { "turnId": "t-7", "steps": [{ "id": "s3", "title": "…", "doneWhen": "…", "status": "running" }] },
  "partial": { "stepId": "s3", "text": "正在改 src/agent/engine.ts 的…" },
  "createdAt": "2026-12-14T08:31:02.113Z"
}
```

`plan` 是**续跑必需**的附加字段:只有 `planHash` 时只能校验"计划有没有变",没法把步骤状态复原回去,所以快照里存一份 `TurnPlan`(v5 新增,`Checkpoint.plan?` 可选,老文件仍可读)。

**写入纪律**:trace / audit 用 append(带 `seq`,崩溃时最多丢最后一行);checkpoint / session / memory 用 tmp+rename(Windows 上按 v1 的退避重试 + copy 兜底)。checkpoint 每步起止各写一次(覆盖写同一文件),同会话只留最新一份;取消或 `discard` 时删除。

---

## 8. 里程碑开发顺序(严格串行,每个都有验收)

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| **M0 骨架** | 目录 + 核心类型 + MockModelClient + loop 骨架 + 1 个 fake 工具 | mock 驱动 loop 测试绿:纯文本轮、单工具轮、多轮工具链、缺 message_stop 报错、权限拒绝路径 |
| **M1 真模型 + 3 工具** | anthropic.ts、read_file/write_file/bash、REPL | 真实 API 完成一轮"读文件→总结";Ctrl-C 可中断;流式文本可见 |
| **M2 会话** | Session 持久化/恢复、UsageTracker、`/cost`、`/resume` | 退出重进恢复后:消息完整、`/cost` 数字延续、下一轮正常 |
| **M3 权限 + 命令** | 权限三档 + y/N prompter + 命令规格表 | workspaceWrite 下 bash 触发 y/N;拒绝时模型收到 isError 并能改道 |
| **M4 上下文** | compaction + 系统提示词组装 + edit_file/glob/grep | 造超阈值会话验证自动压缩;新目录启动能读到上级 AGENTS.md |
| **M5 扩展工具** | web_fetch/web_search/todo/node REPL | 每工具独立单测(本地测试服务器,不碰外网) |
| **M6 深化** | 子代理、hooks、MCP stdio、tool_search、渲染安全边界 | 子代理无 agent 工具且 32 轮封顶;hook 退出码 2 能拦截工具 |
| **M7 变更追踪 + 工具面(v3,已完成)** | 写入类工具上报 `meta.change`、loop 透传 meta、engine 聚合落盘 + `file-change` 事件、右侧工具面(文件树/预览/变更列表/diff/网页预览/终端)、并发会话(≤3) | ① 编辑后 `changes/<sid>.json` 有记录且对话出现 diff 徽标 ② 同文件连续两次编辑只留一条、`before` 是最早内容 ③ 越界路径预览被拒 ④ webview 跳非 http(s)/file 被拦 ⑤ 终端/外部浏览器只能由点击触发 ⑥ 两会话并行不串台 |
| **G1 边界门禁(v4,已完成)** | `sensitivity` 分级 + `Gate` + `Handoff` + `AutoModeGrant` + `AuditSink`;**实际顺序先 G1 后 G2**:门是一切动作的前置条件,记忆归档属于"压缩时"才发生的路径,先立门再改压缩能把风险面收窄 | ① `/permissions allow` 不再直接生效,只发 grant-request ② `rm -rf`/`git push --force` 类命令产出 handoff 且 `execute` 未被调用 ③ 同回合重发被拒命令不再弹窗(per-turn 拒绝记忆) ④ `~/.sigma/audit/YYYY-MM.jsonl` 有对应记录 |
| **G2 记忆归档(v4,已完成)** | archive-first 压缩 + `memory/` 目录 + `index.json`/`INDEX.md` + `memory_search`/`memory_read` + 系统提示词反幻觉三条;**没有 MemoryStore 就不压缩**(fail-honest,不销毁原文) | ① 触发压缩后 `NNNN-full.json` 存在且能还原原文 ② 续接消息首行带 `归档指针 <sessionId>#NNNN` ③ 归档抛错 → 本轮不压缩,`messages` 长度不变 ④ `memory_search` 能定位到指针,`memory_read` 能读回原文 ⑤ 索引损坏按空处理不抛错 |
| **G3 流水线 + 断点(v5,已完成)** | 七阶段状态机(`TurnController`)+ `TurnPlan`/`StepSeed` + locate 4 级 + `plan_write`/`locate_path` + `FileCheckpointStore`/`FileTraceSink` + `abort(mode)`/`resumeFromCheckpoint` + 桌面 `StepTimeline`。capability 探测与 `resolveSuspended` 留到 G4 | ① 暂停后 checkpoint 落盘、`resumeFromCheckpoint` 续跑,已完成步骤不重跑(单测 `暂停与断点续跑` 2 例 + `controller.test.ts` 6 例)② locate 四级各自命中/未命中(`locate.test.ts` 7 例,含全等短路与目录打分)③ 每阶段/步骤/工具都有 trace 事件(`trace.ts` + `checkpoint.test.ts` 9 例)④ `plan_write` 无回合上下文时 fail-honest 报错而非静默成功 |
| **G4 校验 + 反幻觉(v6,已完成)** | `verify_step`(语法 + `doneWhen` 两层,`MAX_VERIFY_ATTEMPTS=2` 后 `escalated`)、`verify_turn`(`TurnVerdict {done,missing,deviations,unverified}`,未覆盖的诉求一律 `unverified`)、`find_capability`(skill/工具/MCP 打分复用)、`resolveSuspended`(挂起项被后续命中接回)、`turn-verdict` 事件 + `StepTimeline` 结论条;**`plan_write status=done` 无校验记录直接拒绝** | ① 注入语法错误 → `verify_step` 判 `ok:false` ② doneWhen 无核验结论 → 不过;第三次仍不过 → `escalated:true` ③ `verify_turn` 故意漏一条 acceptance → 出现在 `unverified` 且 `escalated:true` ④ 未 verify 就标 done 抛错 ⑤ `find_capability` 命中已注册工具/本地 skill,无命中时明说"没有可复用的" ⑥ 挂起步骤被 `locate_path` 命中后 `reused` 记路径、`suspended` 清空 |

每个里程碑收尾:更新本 skill 文末「已确定的用户决策」+ 跑 `typecheck && lint && test` + 一个真实场景 smoke。

---

## 9. 避坑清单(每条都是真实踩过的坑)

1. **流式渲染安全边界**:文本增量不能逐字符直接渲染 markdown——缓冲到空行或闭合的 ``` 围栏后再 flush,否则半截表格/代码块渲染成乱码。
2. **流式 tool input 的空 `{}`**:流式协议里 ContentBlockStart 可能带空对象占位、真实参数随后经 JSON 增量到达——不要把占位 `{}` 当成最终参数。
3. **缺 message_stop**:流中断却无 stop 事件时必须显式报错重试,不能静默把半截 assistant 消息入库。
4. **token 估算**:阈值判断用 `字符数/4` 估算足够;成本展示要用真实 usage。两者别混用。
5. **严格加载**:会话 JSON 加载必须校验 role/block 类型,坏文件报错而不是静默丢弃——静默丢弃会在 resume 时产生 API 400。
6. **Windows 子进程**:spawn bash 类命令注意 `shell` 选项与路径分隔;超时用 kill 整树 + `interrupted:true` 结构化返回。
7. **长输出截断**:bash/grep 结果超长必须截断(如 30000 字符)并注明;否则下一轮请求直接爆上下文。
8. **密钥卫生**:credentials 与环境变量永不写入 session 文件与日志;日志输出前 redact。
9. **原子写**:任何 JSON 落盘走 tmp+rename;直接 overwrite 在崩溃时会留半个文件,而坏会话文件会让 resume 全废。
10. **不要过早抽象 provider**:先把 Anthropic 写好,`ModelClient` 接口留好就行;多 provider 是伪需求。
11. **压缩不归档 = 不可逆失忆**:`messages = [摘要, ...kept]` 之后若先落盘再归档,原文就没了。顺序错了等于没做。
12. **摘要不带指针 = 索引无从建立**:自由文本摘要再漂亮也查不回去;首行指针是硬要求,别当装饰。
13. **用提示词约束危险操作 = 没约束**:模型会被用户话术绕过,或者自己判断"这次应该没事"。门必须在代码里。
14. **自动模式做成一键切换 = 一次误点全线放行**:下拉框、斜杠命令都不能直接写 `allow`;必须二次确认 + 作用域 + 到期。
15. **中断就丢弃半截 = 长任务等于不可用**:超过 30 分钟的活,用户一定会想暂停;pause 才是默认,cancel/discard 是显式选择。
16. **checkpoint 非原子写 = 崩溃后既不能续也不能退**:写 checkpoint 本身先崩,恢复逻辑就拿到半个 JSON;原子写是对自己的容错。
17. **挂起当失败 = 模型开始编路径**:`suspended` 是状态不是错误;明确告诉模型"这条挂了,先做下一步",它才不会去猜一个不存在的目录。
18. **只校验语法不校验意图 = 语法通过、需求跑偏**:`tsc` 绿了不代表这步做对了;`doneWhen` 逐条核对不能省。
19. **verify 只报成功项 = 假完成**:`unverified` 必须显式出现,否则用户以为都做完了。
20. **记忆检索不设上限 = 回查本身爆上下文**:top-k + 截断 + 只说"来自哪段",不要把整段原文灌回去。
21. **before/after 进上下文 = 自我引爆**:一次编辑两份全文,几百行的文件直接把上下文打穿。`meta` 只走事件流,`messages` 里只留 `output`。
22. **合并逻辑写两份 = diff 起点漂移**:引擎与 UI 必须 import 同一个 `mergeFileChange`;各写一份,用户看到的 diff 和盘上的对不上,而且这种 bug 极难复现。
23. **按调用聚合而不是按文件**:同一文件改五次就刷五条记录,每条 diff 都是对自己的重复。按 `path` 合并才可读。
24. **可见性失败就抛错 = 回合白跑**:变更记录是附加能力,写盘失败降级为警告,不能连带任务失败。
25. **把渲染层当可信边界**:预览接口必须在 host 侧自己再校验一次路径;`caller` 传的路径本身就是不可信输入。
26. **webview 不锁协议 = 一条链接直达 file:// 或自定义协议**:`will-navigate` 与 `setWindowOpenHandler` 两个都要管,新窗口外跳系统浏览器。
27. **并发会话忘了 sessionId = 串台**:事件、缓存、落盘少一个 sessionId,A 会话的输出就出现在 B 会话里,而且只在并行时才复现。
28. **全局配置只改 active runner = 后台会话静默用旧配置**:切模型/换权限必须遍历全部 runner;否则后台那条会话跑完了你才发现用的是旧模型。
29. **先写摘要再归档 = 归档失败但上下文已换**:顺序必须是 归档 → 摘要 → 原子替换。任何一步失败只能"不压缩",不能"压缩了一半";`archive` 抛错时连 summarizer 都不该调用。
30. **摘要不带指针 = 记忆在盘上但模型找不到**:指针(`sessionId#NNNN`)要进续接消息首行,并作为 summarizer 的输入之一;否则压缩后模型只能凭残存印象说话,等于把幻觉制度化。
31. **命令风险用正则硬匹配 rm = 要么漏判要么回溯爆炸**:`rm` 的 flag 语法(合并短参、`sudo` 前缀、`--recursive`)不适合单条正则;拆 token 判"是否递归 + 目标是否根/家目录",其余不可逆特征(强推、改历史、下载即执行)才用正则。
32. **allow 模式当成"跳过一切" = 门形同虚设**:`mode==='allow'` 必须先校验 `AutoModeGrant`(scope/expiresAt/grantedBy),没有有效 grant 就退化为逐步询问;grant 只能由 UI 二次确认产生,斜杠命令与模型都无权写入。
33. **暂停也推进阶段 = 续跑时阶段对不上步骤**:暂停时不要 `moveTo('verify-turn')`,当前步骤置 `waiting-user`(不是 `failed`),`restore()` 时把它回置 `running`;只有取消才 `closeOpenSteps()` 并推进阶段。状态机被"顺手推进一下"污染后,续跑会从错误阶段开始。
34. **中断时不压缩 = 反直觉但正确**:暂停/取消路径**不**走 autoCompact——压缩会把断点对着的那段原文抽走,checkpoint 的 `messagesLength` 就指向了不存在的位置。要让压缩发生在回合正常结束时。
35. **checkpoint 只存 hash 不存计划 = 能验不能续**:`planHash` 只能判断"计划是否同一份",续跑还需要步骤状态,所以 `Checkpoint.plan` 存一份 `TurnPlan` 快照。schema 加可选字段,老文件不炸。
36. **`pipeline` 事件早于 `user-message` = 顺序断言全崩**:回合开始先 emit `user-message` 再把 controller `begin()`;否则所有"第一条事件是用户消息"的既有测试与 UI 折叠逻辑都会错位。
37. **相似度用整句硬比 = 好目录被多余词拉低**:`memory store` 对 `memory-store` 的整句分不及阈值,但每个 token 分别比都能上 0.9;打分取"整句 + 每个 token"的最大值。另:全等必须短路返回 1,不要指望余弦/编辑距离自己给出 1。
38. **定位工具拿不到结构化理由 = 模型继续猜路径**:`locate_path` 必须回 `level`/`found`/`candidates` 之外的一句人话 `summary`;只回 `found:false` 时模型会自己编一个"大概是这里"。
39. **语法检查器硬装懂 = 校验变成走过场**:`node --check` 只懂 JS、`bash -n` 只懂 shell,TS/Vue 需要项目自身编译器。没有检查器就回 `unavailable` 并提示跑项目命令,不许当成"通过";假通过比不检查更危险。
40. **doneWhen 不逐条对 = 语法绿了就当需求做完**:`tsc` 过只证明能编译。`verify_setp` 必须逐条要 claims,条件没有结论一律 `satisfied:false`。
41. **允许模型直接标 done = verify 白做**:门要装在 `controller.update` 里(`status==='done'` 且 `attempts===0` 就抛错),只写在提示词里等于没装。
42. **升级阈值不落常量 = 无限重试**:`attempts > 2` 才 `escalated`,而且升级后状态必须变 `failed` 并交给用户;否则模型会一直在同一处打转,把回合预算烧光。
43. **能力探测只给工具名 = 中文需求永远命不中**:`优化简历` 与 `简历优化 职业发展` 的 token 交集是 0、编辑距离也低,要靠二字组(bigram)覆盖;否则探测永远返回空,模型照旧自己写一遍。
44. **挂起判定只看结构化字段 = 模型绕开**:模型走 `plan_write` 只会改 `status`,不会填 `suspended` 结构;`resolveSuspended` 必须同时认 `status==='suspended'`。
45. **终端 Ctrl-C 只 `abort()` 不立暂停标记 = 断点在错误的时间点落盘**:中断要先 `requestPause('pause')` 再 `activeController.abort()`;只断请求的话主循环走异常路径,`interrupted` 拿不到、`markWaitingStep` 不执行,`/continue` 会对着半截状态续跑。
46. **续跑不校验消息长度 = 在别人的上下文里接着跑**:`checkResume(checkpoint, plan, session.messages.length)` 必须拿**真实**长度;不通过就明说原因并给 `rerun`/`discard` 建议,硬续的结果是模型看到重复或缺失的历史。
47. **升级信号只塞在 verdict 里 = 用户根本不会被提醒**:`TurnVerdict.escalated` 对 UI 只是一个字段;必须再发独立 `escalate` 事件进通知流,否则"仍有幻觉交用户判断"只写在文档里。
48. **能力命中不自动回填 = 证据靠模型自觉**:`find_capability` 一命中就写 `reused` + `evidence`;但选目标步骤要 fallback(`currentStepId` → `running` → `pending`),回合早期往往还没有 `currentStepId`,只认它就等于永不回填。

---

## 10. 测试与验证约定

```
pnpm typecheck && pnpm lint && pnpm test    # 每次行为变更的完成门槛
```

- **loop 测试**只用 MockModelClient + 内存 ToolRegistry/Ports,覆盖:纯文本/单工具/多工具链/权限拒绝/hook 拦截/maxTurns/usage 累计/**阶段序列**/**断点恢复**。
- **权限测试**表格驱动:5 模式 × required × sensitivity 组合逐格断言;另加 handoff、grant 到期、拒绝 sticky 三组。
- **压缩测试**:archive-first 顺序(用假 MemoryStore 断言"archive 未被调用时不得替换 messages");指针可解析;失败回滚。
- **记忆测试**:archive → index → search → read 闭环;损坏 index 时不崩且如实报告。
- **流水线测试**:每阶段单独可测(locate 用临时目录造"相似命名目录");`suspended` → `resolve` 路径;`verify-turn` 的 `unverified` 判定。
- **会话测试**:roundtrip(存→载→逐字段相等)+ 坏文件拒绝 + fromSession 恢复用量。
- **工具测试**:临时目录沙箱内真实执行;网络工具用本地测试服务器。
- **变更追踪测试(v3)**:写工具 → 断言 `meta.change` 的 before/after/status 正确(新建时 before 为空串);`mergeFileChange` 的三种合并(同文件二次编辑、created→modified、超出 200 条);落盘失败只出警告;`meta` 脏数据被忽略。
- **并发会话测试(v3)**:两个会话并行跑 mock 回合,断言事件 sessionId 不串、变更记录按会话隔离、超过 3 个返回 `limitReached`、切模型广播到全部 runner。
- **宿主守卫测试(v3)**:`insideWorkspace` 对 `..`、绝对路径、符号链接式越界的拒绝;二进制扩展名返回提示而非正文;webview 导航白名单命中/放行。
- **边界门测试(v4)**:`judgeGate` 表格驱动(5 模式 × required × sensitivity)+ handoff 断言"`execute` 未被调用"+ grant 过期/作用域不匹配 + per-turn 拒绝记忆 + `classifyCommand` 的 `sudo rm -rf ~`、`git push --force`、`curl|sh`、`rm -rf node_modules`(必须是 sensitive 不是 irreversible)。
- **流水线测试(v5)**:`brief.test.ts`(摘要→步骤,`doneWhen` 必填)、`locate.test.ts`(1-4 级各一组,用临时目录造相似命名目录与全等文件名)、`controller.test.ts`(阶段推进、步骤状态流转、暂停置 `waiting-user`、`plan_write` 合并同名步骤)、`checkpoint.test.ts`(原子写、`planHash`、`checkResume` 的 rerun/continue 分支、trace 事件顺序)、`loop.test.ts` 的"暂停与断点续跑"两例(暂停后不丢消息、续跑不重跑已完成迭代)。
- **断点续跑测试(v5)**:断言"暂停时不 autoCompact"与"restore 后 `waiting-user` 回到 `running`"两条语义,这两条是最容易被后续重构悄悄改掉的。
- **校验层测试(v6)**:`verify.test.ts` 用临时目录造好/坏 JSON 断言内置检查器("坏 JSON = error、`.ts` = unavailable 不假装通过");`verifyStep` 表格驱动(语法错 / 无结论 / 无证据 / 第三次升级);`verifyTurn` 断言 missing 与 deviations 分类、未完成步骤与缺证据步骤都进 `unverified`。
- **能力探测测试(v6)**:临时目录造两个同名 skill 只留一个、目录不存在返回空表、中文需求("优化简历")能命中文描述、无命中时 `describeCapabilities` 明说"没有可复用"。
- **假完成门测试(v6)**:未 `recordVerification` 就 `update({status:'done'})` 必须抛错;挂起步骤被 `resolveSuspended` 接回后 `suspended` 清空、`reused` 记路径。
- **宿主接线测试(v7)**:`find-capability.test.ts` 断言"命中即回填 `reused`/`evidence`、未命中不写假证据";`commands/index.test.ts` 断言 `/continue` 与别名 `/cont` 都走 `CommandContext.continueTurn` 且原样透传 `discard`。终端的暂停→`/continue` 全链路靠 smoke 覆盖(单测不碰 Ink 渲染)。
- **记忆层测试(v4)**:archive 落盘与索引、`read` 区间、`search` 命中与片段、`saveSummary` 回填 `summaryPath`、索引损坏返回空数组、同会话序号递增。
- **smoke**:`--fake-model` 跑完整 turn 输出 golden 文件做回归快照;再加一条"kill 后 resume"的端到端脚本。

---

## 11. 协作约定(AI 必读)

- 用户要求"加个工具/加个命令"时:走 §6.3 检查单与 §8 所属层,**不新增顶层抽象**,不顺手重构无关代码。
- 新增渲染层能力时三件套必须成对交付:**引擎/工具侧产出 → host 侧守卫 → UI 入口**,缺一个就不算完成(尤其别只做 UI 直接读文件)。
- 治理层的四个新目录(`governance/ memory/ pipeline/ trace/`)按 G1→G4 一次引入一个;引入时必须走 `core/ports.ts` 接口注入,不允许 `core/` 反向 import。
- 拿不准产品决策(命令名、默认权限、存储位置)时给推荐默认并继续;拿不准**数据格式破坏性变更**(会话 schema、checkpoint schema、记忆索引格式、工具输入语义)时必须先问。
- 新增依赖先列理由征求同意(§3 依赖纪律)。
- 用户推翻本文任何默认时,更新对应章节 + 决策记录;推翻红线时必须显式说明"这是对治理契约的修改",不能悄悄绕。
- 每完成一个里程碑,在下方追加一行决策记录。

## 已确定的用户决策

<!-- 格式:- 日期 | 决策 | 理由。按时间倒序。 -->

- 2026-12-18 | 斜杠命令弹出 + /compact + /skill:输入 `/` 自动弹命令面板(前缀过滤、↑/↓ 选择、Enter/Tab 执行、Esc 关闭),`/model` 前缀切模型选择模式(同键盘交互,Enter 直接切换);命令清单是渲染层本地副本(不 import 引擎侧代码,避免 node:fs 进渲染进程),执行仍走 `runCommand` 单一来源;`maybeAutoCompact` 增 `options.force`(手动压缩跳过双阈值,归档优先/安全切点不变);桌面 `sendMessage` 空闲时把 `/xxx` 路由到本地命令(排队时先入队,避免与回合并发改会话状态) | 用户要求"输入/自动打开命令下拉、上下键选择、加 /compact /skill,/model 上下键选模型"
- 2026-12-18 | 样式主题系统:内置六预设(春·樱语/夏·沧浪/秋·枫火/冬·霜雪/亮色玻璃/暗色星空)+ 用户主题 `~/.sigma/themes/*.css`;注入链路 = `sanitizeThemeCss`(`:root` 纯变量提升 / 其余规则包 `@scope (.app) to (.chat-col)` 并加 `#app` 前缀 / 禁 @import 与非 data: url / `.chat-col` 选择器整条丢弃)→ 全局 `<style>`;主对话区锁定 = `.theme-locked` 钉死原调色板 + `@scope` 结构排除,样式文件无法影响主对话框;格式规范独立成 skill(`sigma-theme`)供 AI 生成兼容主题文件 | 用户要求"保留主对话框样式,其他地方允许自定义,内置春夏秋冬/玻璃/星空主题,并生成 AI 可用的格式 skill";样式文件是用户安装的展示资源,不进 ToolRegistry(铁律 17)
- 2026-12-18 | 产物预览(v3 工具面增补):会话内工具写入的文件(变更记录按 path 聚合)按扩展名归类 页面/图片/视频/代码,右侧工具栏新增「产物」标签页(类型筛选 + 一键预览);html 经 `resolvePreviewTarget` 指定本地页面(工作区校验 + 存在性检查)走内置 webview,图片/视频走 `sigma:read-workspace-media`(data URL,扩展名白名单 + 64MB 上限),其余走文本预览;不可解码容器(mkv/avi)不进 `<video>`,如实归入代码/二进制提示 | 用户要求"对话生成的最终产物可直接在右侧工具栏打开预览";产物数据源复用变更追踪(单一来源),宿主能力仍只由用户点击触发(铁律 17)

- 2026-12-17 | v7 增量:`src/cli/main.tsx` 接整套流水线(`FileCheckpointStore`/`TurnController`/`FileTraceSink`/`deps.lifecycle`/`context.plan`,注册 `plan_write`/`verify_step`/`verify_turn`),新增 `/continue`(别名 `/cont`)、暂停由 `onAbort` 先 `requestPause` 再 `abort`、续跑前跑 `checkResume`;`EngineEvent` 新增独立 `escalate`;`find_capability` 命中即回填步骤 `reused`/`evidence` | §14 挂着的三条"尚未实现"是约束 1/2/3 的最后一公里:终端没有续跑入口,约束 2 的"可中断可续"只在桌面成立;升级只靠字段,用户看不到
- 2026-12-17 | 终端暂停文案定为"已暂停:断点与计划已保存,输入 /continue 接着跑(/continue discard 放弃)",`/continue discard` 同时清断点与暂停标记 | 终端没有步骤面板,提示必须自带下一步动作;`discard` 与引擎 `abort('discard')` 语义对齐
- 2026-12-17 | 桌面侧 `CommandContext.continueTurn` 不做真续跑,只回"请点步骤面板上的「继续执行」" | 桌面续跑走 IPC(`sigma:resume-checkpoint`)而不是斜杠命令,命令里假装续跑会和 UI 状态打架
- 2026-12-17 | `pickTargetStep` 的目标选择顺序:`currentStepId` → `running` → `pending`;**空计划直接放弃回填** | 回合开始时 controller 只有兜底计划、`currentStepId` 常常未设,只认它会让自动回填永不生效
- 2026-12-17 | `escalate` 与 `turn-verdict` 并存,不互相替代 | `turn-verdict` 是数据(给时间线与状态),`escalate` 是通知(给用户);合并会让 UI 需要判断"这条 verdict 该不该弹"

- 2026-12-17 | G4 落地(v6):`src/pipeline/{verify,capability}.ts`、`verify_step`/`verify_turn`/`find_capability` 三工具、`controller.resolveSuspended`/`recordVerification`/`recordVerdict`、`turn-verdict` 事件 + `StepTimeline` 结论条、`ToolContext.capabilities` 能力快照、`PlanBridge` 补四个可选方法 | 用户要求"继续 G4";约束 3 的"编辑前找可复用 + 编辑后校验 + 收尾比对 message"三段此前只有提示词,现在各有机器门
- 2026-12-17 | `plan_write status=done` 在无 `verify_step` 记录时**直接抛错**,而不是只提示 | 假完成的唯一可靠拦法是代码门;提示词约束会被"这次很简单"绕过
- 2026-12-17 | 语法层只做 JSON/JS/shell,TS/Vue 返回 `unavailable` 并要求模型跑项目命令补充证据 | 引入 `typescript` 运行时解析会把 8MB 编译器塞进 Electron 主进程;宁可少判,不许假判
- 2026-12-17 | `verify_turn` 未覆盖的 acceptance 一律 `unverified`(不是"默认完成") | 约束"与用户输入 message 比对"要能证明;默认完成等于把遗漏制度化
- 2026-12-17 | 能力探测只做只读扫描(skill 目录 + 注册表快照),不做 CLI 探测 | 扫 `which` 需要 spawn 且跨平台差异大;skill/工具/MCP 已覆盖绝大多数复用场景
- 2026-12-17 | 中文相似度补 bigram 覆盖(`优化简历` ↔ `简历优化`) | 纯 token 交集对中文恒为 0,能力探测会永远返回空表

- 2026-12-16 | G3 落地(v5):`src/pipeline/{types,brief,locate,checkpoint,trace,controller}.ts` + `plan_write`/`locate_path` 两个工具 + `abort(sessionId?, mode)`/`resumeFromCheckpoint`/`listCheckpoints` + `pipeline` 事件 + 桌面 `StepTimeline`;`runTurn` 拆成"推进用户消息 + `continueTurn`",续跑复用同一 `continueTurn` | 用户要求"在 iteration 分支按新 skill 新增后续功能";续跑必须复用主循环本体,否则暂停/正常两条路径会慢慢长出两套行为
- 2026-12-16 | 中断三态:`pause`(默认,保留断点与 partial)/ `cancel`(关步骤、推阶段、留断点)/ `discard`(关步骤、推阶段、删断点);暂停时步骤置 `waiting-user`,不推阶段,不压缩 | 只有"保留断点"的暂停才叫可续;`discard` 才允许真的丢掉内容
- 2026-12-16 | `Checkpoint` 增可选 `plan?: TurnPlan` 快照 | `planHash` 只能验证计划同一性,无法复原步骤状态;续跑需要数据本体
- 2026-12-16 | locate 四级:`1` 直接存在 → `2` 顶层目录打分(整句 + 每 token 取最高,≥0.5,top3,递归深度 4) → `3` 全树(深度 6、节点预算 4000、阈值 0.6、并入记忆命中) → `4` 挂起并留候选 | 打分只比整句会把 `memory store` 对 `memory-store` 判错;全等短路返回 1,避免"明明同名却 0.9"
- 2026-12-16 | 回合事件顺序固定为 `user-message` → `pipeline` → … | `pipeline` 提前会让既有事件顺序断言与 UI 首条消息折叠错位
- 2026-12-16 | CLI 只注册 `locate_path`,不注册 `plan_write`;桌面/引擎路径两者都注册 | 计划写入依赖回合内 `ctx.plan` 桥;终端版没有流水线,注册了就是死工具,模型会反复撞返回错误(**该条已于 2026-12-17 v7 由"终端接整套流水线"推翻,见上方 v7 记录**)
- 2026-12-16 | 系统提示词增补"执行流水线"六条(先写计划、先 locate、挂起不阻塞、先找可复用、改完自校验、收尾逐条比对) | 流水线只有代码不够,模型不知道有 `plan_write`/`locate_path` 时仍会徒手猜路径

- 2026-12-14 | G1 + G2 落地(v4):门在 `src/governance/{types,gate,command-risk,audit}.ts`,loop 只调 `gate.judge`;授权走 `grant-request` 事件 + `resolveAutoModeGrant`,默认 TTL 30 分钟;记忆在 `src/memory/{types,store}.ts`,压缩改造为 archive-first;新增工具 `memory_search`/`memory_read` | 用户要求"在 iteration 分支按新 skill 新增后续功能";先立门(G1)再改压缩(G2),因为门是所有动作的前置条件
- 2026-12-14 | 实现顺序与审查报告 P0 的差异:报告按"危害大小"排(G2/G3 优先),实际按"依赖关系"排(G1 先行) | 压缩路径只有压缩发生时才能触发,而门覆盖全部工具调用;先把门立住,G2 的改造才有统一入口可挂
- 2026-12-14 | `maybeAutoCompact` 缺 `MemoryStore` 时**直接不压缩**(而非退回旧行为) | 旧行为就是销毁式压缩;没有归档能力时压缩等于删数据,fail-honest 优于"看起来在工作"
- 2026-12-14 | 归档失败 / 摘要失败都返回 `false` 且 `messages` 不变;`saveSummary` 失败只做 best-effort(指针已在索引里) | R2:宁可上下文变长,不可丢原文;摘要文件缺失可以由 `memory_read` 直接读原文补偿
- 2026-12-14 | 中断 `pause`/checkpoint 仍未实现(G3);当前 `abort` 语义维持"丢弃半截回复",v2 的推翻记录继续有效但尚未落地 | 本轮聚焦 G1/G2;R4 是 G3 的验收项,不能靠改文档冒充完成(**该条已于 2026-12-16 由 G3 覆补,见上方 v5 记录**)
- 2026-12-14 | 宿主面增补(v3):变更追踪(`meta.change` → `file-change` 事件 → `~/.sigma/changes/<sid>.json`,按 path 聚合 ≤200)、右侧工具面(标签 `home/browser/files/changes/diff/file`)、工作区文件树与预览(≤800 节点 / 深度 6 / 正文 20 万字符 / 二进制只提示)、内嵌网页预览(webview 仅 `http/https/file`) | 用户要求"根据新增代码更新 skill";可审阅的编辑证据是 R1 审计在 UI 上的落点
- 2026-12-14 | 宿主能力(开终端、开外部浏览器、读工作区文件、webview)一律不注册为 agent 工具,只能由用户点击触发;host 侧做 `insideWorkspace` 二次校验 | 铁律 17:宿主能力是用户的手,不是模型的手;一旦变成工具就等于给模型开了后门
- 2026-12-14 | 并发会话契约:上限 3、一会话一 runner、会话级事件必带 sessionId、全局配置变更广播到全部 runner | 代码已支持并行会话,此前 skill 未记录;不写契约必然串台
- 2026-12-14 | 新增依赖 `diff` / `vue-diff-next` / `vue3-file-tree`;electron-builder 走 npmmirror 镜像 | diff 渲染与文件树手写成本高于引入;镜像是国内下载 electron 的现实解法,不违反"20 行手写"纪律(这不是 20 行能解决的)
- 2026-12-14 | 治理契约入宪(v2):§2 四条红线(R1 受控边界 / R2 记忆不灭 / R3 流水线固定 / R4 断点可续)+ §6.3-§6.9 契约 + §8 的 G1-G4 里程碑 | 用户四条约束审查后要求;审查证据见 `docs/constraint-audit-2026-12-14.md`
- 2026-12-14 | 推翻 v1「中断即丢弃半截回复」:中断默认 `pause`,写 checkpoint 与 partial,可续跑;`discard` 仅保留为显式选项 | R4 要求保留中断点并支持续跑
- 2026-12-14 | 压缩语义由「摘要替换」改为 archive-first(归档→带指针摘要→原子替换),任何一步失败则放弃压缩 | R2 要求完整上下文记忆 + 可反查索引
- 2026-12-14 | 权限模型在偏序之外增加 `sensitivity` 分级与 `Gate`;`allow` 不再是"跳过一切",只在有效 `AutoModeGrant` 范围内生效 | R1 要求全自动需显式确认、敏感操作收缩为用户执行
- 2026-12-14 | 输入栏重构:textarea 自动扩高(上限 10 行)、面板级 focus 态、工具栏(＋添加下拉=上传文件/添加工作目录、命令下拉、模型切换、模式自定义下拉与命令菜单同款样式、发送⇄停止);`添加工作目录` = 引擎 `setWorkingDirectory`(cwd/分支/系统提示词跟随并持久化到 config.cwd) | 用户要求;工作目录持久化进 config.json 单一配置源
- 2026-12-14 | 桌面 UI v2:无边框自定义标题栏(窗口控制走 `sigma:window-control` IPC)、明暗主题(CSS 变量 + localStorage)、会话删除二次确认(engine.removeSession,删当前会话自动重置)、模型配置页(入口档案 CRUD + 一键获取 /v1/models + 模型映射 + 兜底模型;回合失败非认证/非中断时引擎自动回滚重试一次) | 用户逐条要求;Windows EPERM 坑:rename 被杀软占用会失败,原子写改为退避重试+copy 兜底(src/fs/atomic.ts)
- 2026-12-14 | Agent 能力抽离为框架无关接口层:`src/agent/types.ts`(`AgentEngine` 接口:sendMessage/abort/session/模型/凭证/权限 resolve)+ `createAgentEngine` 工厂;桌面端 = Electron 主进程托管引擎(`desktop/main`,IPC `sigma:*`)+ preload `contextBridge`(`window.sigma`)+ Vue 渲染层(`desktop/renderer`);CLI(Ink)保持独立未迁移 | 用户要求"能力抽离成接口 + Vue 单独写 UI + Electron 桌面端";依赖 electron/electron-vite/vue/@vitejs/plugin-vue;打包安装器(electron-builder)未引入,暂以 desktop:dev/build 运行
- 2026-12-12 | REPL 内交互式凭证配置:未配置时启动即引导输入 token(打码)/baseURL(回车用默认网关),`/login` 随时重配;保存后重建客户端(clientRef 注入主循环/子代理/摘要)并刷新横幅 | 用户要求"在命令窗口直接根据提示输入 token 和 baseURL"
- 2026-12-12 | 认证只保留 `~/.sigma/credentials.json` 一条路:删除 Anthropic 平台登录(ant auth login)/环境变量的引导与 fallback 指引;模型列表用户自定义管理(`/model add|remove <id>` 持久化到 config.json 的 models,`/model <id>` 切换时自动加入列表) | 用户要求"删除登录 anthropic 认证的步骤,允许用户自己定义添加模型"
- 2026-12-12 | 凭证实装 `~/.sigma/credentials.json`(authToken/apiKey/baseURL,file 优先于环境变量),认证失败时报错内嵌补救指引与网关示例 | 用户实测 REPL 报未认证:其终端无 ANTHROPIC_AUTH_TOKEN(网关配置只存在于 Claude Code 会话 env,不传给用户 shell);落实 §3 蓝图中既定的 credentials.json 存储
- 2026-12-12 | CLI 界面改用 Ink(React)渲染,推翻本文 §2 "readline + 手写 ANSI、不引入 ink"的默认 | 用户明确要求"添加 Ink 框架生成命令行 UI";架构不受影响:core 仍纯净,Ink 只落在 cli/ 边界(命令式 loop 经 UiStore 桥接响应式渲染);新增依赖 ink + react
- 2026-12-12 | 模型自定义持久化:`~/.sigma/config.json`(model/models/permissionMode/baseURL),解析优先级 flag > config > env > 默认;`/model <id>` 切换并写回 | 用户反馈"模型不能自定义";config 显式选择压过环境变量(环境变量可能被外部注入坏值)
- 2026-12-12 | M2-M6 全部完成:会话持久化/`/cost`/`/resume`、命令规格表单一来源、compaction(双阈值+双 Summarizer+安全切点)、系统提示词组装(AGENTS/CLAUDE 祖先链+git 快照)、edit/glob/grep、web_fetch/web_search/todo/node_repl、子代理(禁递归+32 轮)、hooks(函数+shell 退出码协议)、MCP stdio(延迟载入、失败显式跳过)、tool_search 延迟加载、按行渲染缓冲;115 测试全绿+真实 API 验收通过 | 项目主体完工,后续按需增量打磨
- 2026-12-12 | 压缩产物(system 续接消息)由 Anthropic 适配器合并进 system 参数下发 | Messages API 不允许 messages[0] 为 system;合并后保留侧仍是合法前缀(切点只落纯文本 user 消息)
- 2026-12-12 | MCP 工具 requiredPermission 一律 dangerFullAccess、入参 z.custom 透传(toJSONSchema 由注册表兜底宽松 object)| MCP 能力未知,保守默认;依赖 @modelcontextprotocol/sdk(skill §2 预批)
- 2026-12-12 | REPL readline question API 只接提示符 pending 之后的输入行;回合中键入的行被丢弃属预期行为 | 管道测试需在提示符出现后延迟输入
- 2026-12-12 | M1 完成:Anthropic SDK 适配 + read_file/write_file/bash + REPL(最小 y/N prompter),真实验收「读文件→总结」通过,52 测试全绿 | 下一步 M2(会话持久化/`/cost`/`/resume`)
- 2026-12-12 | 模型接入环境 = 智谱 open.bigmodel.cn 的 Anthropic 兼容网关,可用模型 `glm-5.3-flash`(`[1m]` 别名后缀不被 API 接受);网关对 thinking/output_config/cache_control 参数均容忍;推理以 `<thinking>` 文本标签混入正文 | 用户实际接入环境;DEFAULT_MODEL 保持 `claude-opus-5-5`,env/flag 可覆盖
- 2026-12-12 | core 契约微调:ContentBlock 增加 `thinking` 块(含 signature),AgentEvent 增加 thinking_delta/signature_delta | 官方模型 adaptive thinking 必产 thinking 块,原样回传才能通过 preserved-thinking 校验;thinking 块顺序保持在 text 之前
- 2026-12-12 | 权限默认模式 = `workspaceWrite`(推翻本文 dangerFullAccess 建议) | 用户选择;dangerFullAccess 级工具(bash/网络)走 y/N 确认,权限机制本身不变
- 2026-12-12 | 模型接入:Anthropic SDK 为首个实现,但 `ModelClient` 接口保持 provider 中立(core 不泄漏 Anthropic 类型) | 用户选择"多 provider 预留";仍遵守 §7.10,不提前实现第二个 provider
- 2026-12-12 | 工程规范采用 antfu 约定:@antfu/eslint-config(flat + antislop)、knip、测试与源码同目录、`pnpm ci` 门禁 | 用户环境以 antfu skill 为工程标配;TypeScript 用 6.x(typescript-eslint 尚不支持 TS 7)
- 2026-12-12 | 产品名/命令名 = Sigma(`sigma`,存储目录 `~/.sigma/`) | 与工作区目录同名
- 2026-12-12 | M0 骨架完成:核心类型 + MockModelClient + runTurn + echo 工具,32 测试 + smoke 全绿 | 下一步 M1(真模型 + read/write/bash + REPL)

---

## 13. 约束 → 实现 → 验收 对照表

| 用户约束 | 落点 | 机器可判的验收 |
|---|---|---|
| 明确受控边界、权限收缩、敏感操作交用户执行 | §2 R1;§6.3 `sensitivity`/`handoff`;§6.4 `Gate`/`Handoff`;§7 audit | irreversible 工具在无 grant 下**必然**返回 handoff(测试断言 `result.handoff != null` 且 `execute` 未被调用) |
| 全自动需用户确认才开启,开启后默认允许 | §6.4 `AutoModeGrant`(scope/expires/grantedBy) | 任何非 `ui-confirm` 来源的 `allow` 写入被拒;grant 过期后 gate 自动回到询问 |
| 超阈值自动压缩并落地完整记忆 | §6.6 archive-first;§6.7 `MemoryStore.archive`;§7 memory/ | 压缩后 `full.json` 可还原原文;摘要首行正则匹配;归档失败则不压缩 |
| 压缩记忆与完整记忆建立索引 | §6.7 `index()` / `index.json` / `INDEX.md`;摘要指针 | 给定 segmentId 能唯一定位 raw 文件;`index.json` 与目录文件一一对应 |
| 幻觉/模棱两可时回查完整记忆 | §6.7 反幻觉阶梯;§6.6 system prompt 三条硬指令 | 构造"上下文已压掉"的问答,链路里出现 `memory` 类 trace 且回答引用 segmentId |
| 仍有幻觉交用户判断兜底 | §6.9 `escalate` 事件;阶梯第 5 级;§14「R2/R3 升级事件」 | `TurnVerdict.escalated` 为真时**同时**发 `escalate` 事件,渲染层必须有可见通知;无法验证的结论不得使用肯定断言 |
| message 先成摘要再分步骤 | §6.8 ingest / plan | `TaskBrief.acceptance` 非空;`steps[]` 每步 `doneWhen` 非空 |
| 先查指定位置,再扫最外层相似命名目录,再递归 | §6.8 locate 4 级 + 相似度打分 | 造"相似命名目录"临时树,断言 `level=2` 命中且 `candidates` 有分数 |
| 全找不到则挂起,后续步骤命中再引用 | §6.8 `suspended` + `resolveSuspended` | 断言挂起后**后续步骤仍执行**,且命中时 `reused` 被记录 |
| 编辑前先发现 skill/工具/第三方并复用 | §6.8 capability 顺序;`find_capability` + `probeCapabilities`;命中自动回填 `reused` | 有可复用项时能列出(名字 + 分数)且步骤 `reused`/`evidence` 被自动写入;无复用项时 `summary` 明确"没有可复用的"且不写假证据;`capability.test` 与 `find-capability.test` 各覆盖命中与空命中 |
| 编辑遵守权限约定 | §6.4 gate 在 act 前执行 | 敏感写入必过 gate,handoff 时文件未被修改(mtime 断言) |
| 编辑后校验语法 / 是否符合步骤 | §6.8 verify-step 两层;`verify_step` + `verifyStep` | 注入语法错误 → `ok:false` 且步骤不前进;doneWhen 无结论不算过;第三次仍不过 → `escalated:true` 且状态 `failed`;无校验记录标 done 直接抛错 |
| 完成后与原始 message 比对 | §6.8 verify-turn `TurnVerdict`;`verify_turn` + `verifyTurn` | 故意漏做一条 acceptance → 出现在 `unverified` 且 `escalated:true`,回答必须说明缺口 |
| 每步可追踪 | §6.9 `TraceEvent` + §7 traces jsonl | 由 trace 能重建"阶段→步骤→工具"完整时间线 |
| 可中断、保留中断点、从中断点继续 | §6.9 pause/checkpoint/resume;§14「R4 终端续跑」 | kill 进程后 resume,已完成步骤不重跑、未完成步骤继续;**终端** Ctrl-C → `/continue` 与**桌面**步骤面板"继续执行"走同一个 `continueTurn` |
| 每步完整思考过程 + 步骤状态 | §6.1 `thinking_delta.stepId` + `step` 事件 + UI 时间线 | 每步都有 `reasoningSummary` 与状态流转记录(`pending→running→done` 可断言) |
| 编辑可被用户审阅、可回溯(v3) | §6.11 变更追踪;§7 `changes/` | 编辑后 `changes/<sid>.json` 有记录、对话出现 diff 徽标、可下载 `.patch` |
| 宿主能力不得成为绕过门的后门(v3) | §5.17;§6.11 能力边界表 | ToolRegistry 中不存在 terminal/browser/preview 类工具;越界路径被 host 拒绝 |
| 并发会话不串台(v3) | §6.10;§5.18 | 两会话并行时事件、变更记录、权限请求按 sessionId 严格隔离;超限返回 `limitReached` |

---

## 14. 实现落点(G1/G2/G3 已落地,改动前先读这里)

| 契约 | 文件 | 关键符号 | 接线点 |
|---|---|---|---|
| R1 敏感度 | `src/governance/types.ts` | `Sensitivity` / `maxSensitivity` / `Handoff` / `AutoModeGrant` / `AuditEvent` | `src/tools/types.ts` 的 `ToolSpec.sensitivity`;各工具声明 `sensitivity`(readonly→reversible、写/危险→sensitive) |
| R1 命令风险 | `src/governance/command-risk.ts` | `classifyCommand`(rm 拆 token,其余正则)/ `effectiveSensitivity` | `src/core/loop.ts` 在调 gate 前算一次 |
| R1 门 | `src/governance/gate.ts` | `judgeGate`(纯函数)/ `createGate`(带 per-turn 拒绝记忆)/ `isGrantActive` | `loop.runTurn` 取 `deps.gate ?? createGate(...)`,每回合 `beginTurn()` |
| R1 审计 | `src/governance/audit.ts` | `FileAuditSink`(append-only,`~/.sigma/audit/YYYY-MM.jsonl`) | engine 构造一次,注入每个 runner 的 `deps.audit` |
| R1 授权 | `src/agent/engine.ts` | `requestAutoGrant` / `applyMode` / `resolveAutoModeGrant`(`DEFAULT_GRANT_TTL_MINUTES=30`) | `EngineEvent.grant-request` → preload `resolveAutoModeGrant` → `GrantDialog.vue`;`/permissions allow` 只发申请(`CommandContext.requestAutoMode`) |
| R2 压缩 | `src/compaction/index.ts` | `maybeAutoCompact`(归档→摘要→原子替换;缺 memory 直接 false) | engine 的 `autoCompact` 注入同一个 `FileMemoryStore` |
| R2 记忆 | `src/memory/{types,store}.ts` | `MemoryStore` / `FileMemoryStore`(`archive`/`saveSummary`/`index`/`search`/`read`) | `~/.sigma/memory/{index.json,INDEX.md,<sid>/NNNN-full.json,NNNN-summary.md}` |
| R2 回查 | `src/tools/memory-{search,read}.ts` | 只读工具,`sensitivity: 'reversible'` | engine 与 CLI 都注册;提示词见 `src/prompts/system.ts` |
| R3 计划 | `src/pipeline/{types,brief,controller}.ts` | `TurnPlan`/`StepSeed`/`Phase`/`STEP_STATUS_LABEL`/`TurnController`(`begin`/`write`/`startStep`/`markWaitingStep`/`moveTo`/`saveCheckpoint`/`restore`/`shouldPause`) | engine 每 runner 一个 controller,`onPlan` → `pipeline` 事件 → 桌面 `store.state.pipeline` |
| R3 定位 | `src/pipeline/locate.ts` | `locateTarget`(4 级)/ `dirScore` / `describeLocate` / `SKIP_DIRS` | `locate_path` 工具;`memoryHits` 由调用方传入 |
| R3 工具 | `src/tools/{plan-write,locate-path}.ts` | `plan_write`(`set|update`,走 `ctx.plan`)/ `locate_path`(回 `level`+`summary`) | `ToolContext.plan?: PlanBridge`(`src/tools/types.ts`);v7 起 engine 与 CLI **都**注册完整四个流水线工具(`plan_write`/`locate_path`/`verify_step`/`verify_turn`)与 `find_capability` |
| R4 断点 | `src/pipeline/checkpoint.ts` | `FileCheckpointStore`(原子写)/ `planHash` / `checkResume`(`rerun`/`continue`) | engine 每 runner 注入,`checkpointDir` 默认 `~/.sigma/checkpoints` |
| R4 追踪 | `src/pipeline/trace.ts` | `FileTraceSink`(append + 串行队列 + `seq`) | `~/.sigma/traces/<sid>.jsonl`;`traceDir` 可注入 |
| R4 中断 | `src/core/loop.ts` / `src/agent/engine.ts` | `continueTurn` + `TurnDeps.lifecycle`(`shouldPause`/`onIteration`/`onToolStart`/`onToolEnd`)/ `TurnSummary.interrupted` | engine `abort(sessionId?, mode)`、`resumeFromCheckpoint`、`listCheckpoints`;`guardNewTurn` 统一"同会话串行 + 全局 ≤3" |
| R4 续跑 UI | `desktop/renderer/src/components/StepTimeline.vue` + `store.ts` | 折叠式步骤时间线;`waiting-user` 时出"继续执行/放弃断点";IPC `sigma:resume-checkpoint`、`sigma:list-checkpoints` | 挂在 `Composer.vue` 的 `GrantDialog` 之前 |
| R3 校验 | `src/pipeline/verify.ts` | `createSyntaxChecker`(JSON/JS/shell,其余 `unavailable`)/ `verifyStep`(两层)/ `verifyTurn`(`TurnVerdict`)/ `describeVerdict` | `verify_step`、`verify_turn` 两工具走 `ctx.plan`;`MAX_VERIFY_ATTEMPTS=2` 后 `escalated` |
| R3 能力 | `src/pipeline/capability.ts` | `probeCapabilities`(skill 目录 + 工具名 + MCP 名)/ `matchCapabilities`(token + 编辑距离 + 中文 bigram)/ `describeCapabilities` | `find_capability` 工具读 `ToolContext.capabilities`(engine 构造 runner 时填 `registry.names()` 与已连 MCP) |
| R3 挂起接回 | `src/pipeline/controller.ts` | `resolveSuspended`(认 `status==='suspended'` 与结构化 `suspended`)/ `recordVerification` / `recordVerdict` / `attemptsOf` | `locate_path` 命中即接回(回 `resolvedStepId`);`turn-verdict` 事件 → `store.state.verdict` → `StepTimeline` 结论条 |
| R3 假完成门 | `src/pipeline/controller.ts` | `update()` 在 `status==='done'` 且 `attemptsOf===0` 时抛错 | 无 `verify_step` 记录就标 done 必失败,提示词与代码双保险 |
| R4 终端续跑 | `src/cli/main.tsx` + `src/commands/index.ts` | `runUserTurn` / `settlePause` / `resumePausedTurn` / `finishTurn`;`CommandContext.continueTurn`;`/continue`(别名 `/cont`) | `onAbort` 先 `requestPause('pause')` 再 `abort()`;`interrupted` → `settlePause` 落断点;`/continue` → `load` → `checkResume` → `restore` → `continueTurn`(同一主循环) |
| R2/R3 升级事件 | `src/agent/types.ts` + `src/agent/engine.ts` + `desktop/renderer/src/store.ts` | `EngineEvent.escalate`(`{sessionId, verdict}`) | `onVerdict` 内 `verdict.escalated` 时同时发 `turn-verdict` 与 `escalate`;渲染层把 `escalate` 推进通知流("有 N 条结论模型无法自行确认") |
| R3 能力回填 | `src/tools/find-capability.ts` | `pickTargetStep` + 命中即 `ctx.plan.update(目标步骤, {reused, evidence})`,输出里带 `recordedOn` | 目标步骤:已 `reused` 的不覆盖;无计划或无命中时什么都不写(绝不造假证据) |

**已全部落地**:v7 后 §14 不再有"尚未实现"项。约束 2 的可中断可续在**终端与桌面两端**都成立(终端 `/continue`,桌面步骤面板"继续执行");约束 3 的"编辑前找可复用"现在由 `find_capability` 自动留证,不依赖模型自觉。

验证命令:`pnpm typecheck && pnpm typecheck:desktop && pnpm lint && pnpm knip && pnpm test`。
本机(Windows,无 bash)基线:`src/hooks/runner.test.ts` 1 例 + `src/tools/bash.test.ts` 1 例因缺 bash 失败(共 309 例中 2 失败),属既有环境性失败;判断回归看"是否新增失败项"。