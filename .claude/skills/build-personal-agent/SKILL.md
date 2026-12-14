---
name: build-personal-agent
description: 用 TypeScript 开发或扩展用户 personal agent CLI 工具(用于日常工作/开发/学习/研究)。触发场景:用户要求创建自己的 agent、新增/修改 agent 工具、调整 agent loop、权限、会话持久化、上下文压缩、子代理、MCP 接入、系统提示词组装等 harness 能力,或咨询 agent 架构取舍。内置技术选型、目录蓝图、核心接口契约、里程碑开发顺序与避坑清单,架构模式经 claw-code(claude-code 净室重写)项目验证。
---

# build-personal-agent:个人 Agent 工具开发指南

你的任务:协助用户用 TypeScript 开发一款**自己使用的 agent CLI 工具**。本 skill 是这套工具的架构宪法——所有实现决策优先遵循这里的契约;用户明确提出不同选择时,以用户为准并记入文末「已确定的用户决策」。

设计出处:本 skill 的架构模式提炼自 claw-code 项目(一个经全源码审计的 claude-code 净室重写)的验证实践,核心理念是 **"内核纯净、边界适配、fail-honest"**。

---

## 1. 产品定位(先和用户对齐,不要跳过)

一款终端 REPL 形态的个人 agent,服务四个场景:

| 场景 | 核心工具 |
|---|---|
| 日常开发 | bash、read/write/edit_file、glob/grep、git 辅助 |
| 日常工作 | todo 管理、笔记追加、提醒 |
| 学习 | node REPL 快速实验、web_fetch、web_search |
| 研究 | 网页/论文抓取转 markdown、长期笔记、子代理调研 |

**MVP 原则**:宁可先交付「3 个工具 + 稳定 loop + 会话恢复」,也不要一次铺开 18 个工具。工具数量增长时再引入延迟加载(见 §5 ToolSearch)。

开工前确认三件事(用户未说则用默认):① 产品名与命令名;② 模型接入方式(默认 Anthropic API key + 可配置 baseURL 网关);③ 权限默认模式(个人机器建议 `dangerFullAccess`,但机制必须存在;Sigma 实际默认 `workspaceWrite`,见文末决策记录)。

---

## 2. 技术选型(默认栈,用户可覆盖)

```
Node.js ≥ 20(推荐 22)+ TypeScript 5.x + ESM
模型接入: @anthropic-ai/sdk(流式 + tool use;baseURL 可换网关)
输入校验: zod(单一来源:推导 JSON Schema 给 API + 运行时校验 + 类型推导)
  - zod v4 原生 z.toJSONSchema();v3 用 zod-to-json-schema
CLI: readline 接口 + 手写 ANSI 渲染起步(不引入 ink,直到需要全屏布局)
子进程: node:child_process(spawn,注意 Windows shell 差异)
测试: vitest;进程外壳: tsx 或编译后 node 运行
存储: JSON 文件,~/.<产品名>/(sessions/, credentials.json, todos.json)
MCP(后期): @modelcontextprotocol/sdk 的 stdio client
```

**依赖纪律**:每加一个依赖先问"能否 20 行手写解决?"。禁止引入框架级 agent SDK(copilotkit/langchain 等)——这个项目的目的就是自己掌握 harness。

---

## 3. 目录蓝图

```
src/
├── core/            # ★ agent loop,纯编排,零直接 IO
│   ├── types.ts     #    AgentEvent / AgentMessage / ContentBlock / TurnSummary
│   ├── loop.ts      #    runTurn(session, deps)
│   └── usage.ts     #    UsageTracker(含 fromSession 恢复)
├── model/           # ModelClient 接口 + 实现
│   ├── types.ts     #    interface ModelClient / ModelRequest
│   ├── anthropic.ts #    官方 SDK 适配 → AgentEvent 流
│   └── mock.ts      #    ★ 测试用脚本化客户端,M0 就必须有
├── tools/           # 工具注册表 + 各工具实现(一文件一工具)
│   ├── types.ts     #    ToolSpec / ToolResult / ToolContext
│   ├── registry.ts  #    defineTool / ToolRegistry
│   └── bash.ts file.ts search.ts web.ts todo.ts ...
├── permissions/
│   ├── types.ts     #    PermissionMode 偏序 + Decision
│   ├── policy.ts    #    authorize(纯函数)
│   └── prompter.ts  #    PermissionPrompter 接口,CLI 实现放 cli/
├── session/         # Session 模型 + 严格校验加载 + 原子写盘
├── compaction/      # 阈值判断 + Summarizer 接口(启发式/模型两种实现)
├── prompts/         # 系统提示词组装 + AGENTS.md/CLAUDE.md 祖先链发现
├── commands/        # 斜杠命令规格表(单一来源)+ 解析
├── hooks/           # Pre/PostToolUse:TS 函数 + 可选 shell 命令(退出码协议)
├── subagent/        # spawnSubagent:受限工具子集、独立会话、禁递归
└── cli/             # REPL、流式渲染(安全边界)、权限 y/N、命令分发
```

---

## 4. 核心架构铁律(违反即返工)

1. **内核纯净**:`core/loop.ts` 不 import 任何 HTTP/终端/文件系统模块。它只依赖注入进来的接口(`ModelClient`/`ToolRegistry`/`PermissionPolicy`/`PermissionPrompter`),UI 副作用只通过 `onEvent` 回调流出。这是整个架构的第一原则——回报是:loop 可以用 mock 模型做全量单元测试,同一个循环同时服务交互模式与 JSON 输出模式。
2. **事件流单一表达**:模型产出统一为 `AgentEvent` 联合类型,渲染层订阅事件而非轮询;文本增量渲染与结构化消息重组都消费同一个事件流。
3. **工具 schema 单一来源**:zod schema 同时生成 API 的 JSON Schema、运行时校验和 TS 类型。禁止手写两份。
4. **权限是纯函数**:authorize 只做偏序比较 + 可选 prompter,无 IO、无状态,表格驱动测试全覆盖。
5. **会话可恢复优先**:usage 内嵌在每条 assistant 消息上持久化;恢复会话时从消息重建 UsageTracker——这保证 auto-compact 阈值跨会话仍然正确(claw-code 验证过的关键技巧)。
6. **保守默认**:未注册工具的所需权限默认最高档;会话加载严格校验(未知字段/角色一律报错);写盘一律 tmp+rename 原子替换。
7. **fail-honest**:沙箱/网络/工具降级时,如实返回结构化的降级原因(如 `fallbackReason`),不假装成功。
8. **子代理禁递归**:所有子代理的工具子集一律剔除 Agent 工具本身;轮数上限(32);独立会话;结果以 tool_result 回到主循环。
9. **命令单一来源**:斜杠命令的名称/参数/帮助文本/补全候选全部从一张规格表生成。
10. **行为变更必带测试**:改 loop/权限/持久化,先写或改测试;`typecheck && lint && test` 全绿才算完成。

---

## 5. 核心接口契约(实现时照此签名,可微调不可换语义)

### 5.1 事件与消息

```ts
// src/core/types.ts
export type TokenUsage = {
  inputTokens: number; outputTokens: number;
  cacheReadTokens?: number; cacheCreationTokens?: number;
};

export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "usage"; usage: TokenUsage }
  | { type: "message_stop" };

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; output: string; isError: boolean };

export type AgentMessage = {
  role: "user" | "assistant" | "system";
  content: ContentBlock[];
  usage?: TokenUsage;          // ★ 内嵌,恢复会话的根据
};
```

### 5.2 模型客户端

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

Anthropic 适配要点:`client.messages.stream()` 逐事件转发 text_delta 给 UI;`await stream.finalMessage()` 取完整块,从中产出 `tool_use`/`usage`/`message_stop`。这个"流式给眼睛、终态给逻辑"的双轨模式简单且正确,先这样写。

Mock 客户端:`new MockModelClient([{ toolUse: {...} }, { text: "done" }])`,按脚本逐轮产出——**loop 的全部测试都靠它,不碰网络**。

### 5.3 工具

```ts
// src/tools/types.ts
import type { z } from "zod";

export type ToolContext = { cwd: string; signal?: AbortSignal; env: Record<string, string> };

export type ToolResult = {
  output: string;                    // 给模型看(通常 JSON.stringify 的结构化输出)
  isError?: boolean;
  meta?: Record<string, unknown>;    // 给 UI/审计,不进模型上下文
};

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;               // 写给模型:何时用/何时不用/输出格式
  schema: S;
  requiredPermission: PermissionMode;
  execute(input: z.infer<S>, ctx: ToolContext): Promise<ToolResult>;
}

export class ToolRegistry {
  register(spec: ToolSpec): void;
  definitions(allowed?: Set<string>): Array<{ name: string; description: string; inputSchema: object }>;
  async execute(name: string, rawInput: string, ctx: ToolContext): Promise<ToolResult>; // JSON.parse + schema 校验 + 白名单
}
```

**新工具检查单**:① zod schema + 描述含正反例;② `requiredPermission` 标对(纯读=readonly,写工作区=workspaceWrite,进程/网络/越界=dangerFullAccess);③ 超时与中断(signal);④ 错误返回结构化 `isError` 结果而非 throw;⑤ 输出截断保护(长 stdout 截断并注明"已截断");⑥ registry 注册 + 单测;⑦ 若权限收窄模式下应被拦,补一条 authorize 测试。

### 5.4 权限

```ts
// src/permissions/types.ts
export const PERMISSION_ORDER = { readonly: 1, workspaceWrite: 2, dangerFullAccess: 3, prompt: 4, allow: 5 } as const;
export type PermissionMode = keyof typeof PERMISSION_ORDER;

export type PermissionRequest = { tool: string; inputSummary: string; required: PermissionMode; active: PermissionMode };
export type PrompterDecision = { decision: "allow" } | { decision: "deny"; reason: string };
export interface PermissionPrompter { decide(req: PermissionRequest): Promise<PrompterDecision>; }

// src/permissions/policy.ts —— 纯函数
export function authorize(policy: { mode: PermissionMode; requiredFor(t: string): PermissionMode },
  tool: string, prompter?: PermissionPrompter): Promise<PermissionDecision>;
```

判定语义(与 claw-code 一致,必须完整保留):`active === "allow" || ORDER[active] >= ORDER[required]` → 放行;`active === "prompt"` 或 `workspaceWrite` 遇 `dangerFullAccess` 需求 → 问 prompter(无 prompter = 拒绝);其余直接拒绝且不提示。`requiredFor` 对未注册工具返回 `dangerFullAccess`(保守默认)。

### 5.5 主循环

```ts
// src/core/loop.ts
export interface TurnDeps {
  model: ModelClient;
  tools: ToolRegistry;
  permissions: PermissionPolicy;
  usage: UsageTracker;
  prompter?: PermissionPrompter;
  hooks?: HookRunner;                       // 可缺省
  onEvent?: (e: AgentEvent) => void;        // ★ UI 副作用唯一出口
  maxTurns?: number;                        // 默认 Number.MAX_SAFE_INTEGER;子代理 32
  autoCompact?: CompactionConfig;           // 默认阈值 150_000 累计 input tokens
}

export async function runTurn(session: Session, userInput: string, deps: TurnDeps): Promise<TurnSummary>;
```

循环体逻辑(照抄语义):push 用户消息 → 事件流(逐个 `onEvent` 透传)→ `buildAssistantMessage`(**没收到 message_stop 必须抛错**;usage 记入 tracker 并内嵌到消息)→ 无 tool_use 则结束 → 否则对每个 tool_use 依次:authorize → deny 时产出 isError tool_result;allow 时 pre-hook → 执行 → post-hook(可把结果改判 isError)→ push tool_result → 下一轮迭代 → 结束后 `maybeAutoCompact()` → 返回 `TurnSummary { iterations, usage, autoCompacted }`。

### 5.6 会话 / 压缩 / 系统提示词

- **Session**:`save()` 原子写(tmp+rename);`load()` 严格校验,带 `version` 字段留迁移余地;文件放 `~/.<产品名>/sessions/<ts>.json`。
- **Compaction**:接口化 `Summarizer { summarize(messages): Promise<string> }`,两个实现:`HeuristicSummarizer`(零成本:保留最近 N=4 条,旧消息压成 Scope/最近用户请求/涉及文件/时间线)与 `ModelSummarizer`(用同一个 ModelClient 配廉价 prompt 生成摘要,个人 agent 推荐默认这个,启发式做降级)。压缩产物是一条 system 续接消息("本会话被压缩继续…")。**两个阈值条件(消息数 & token)都满足才压**,防止小会话被误压。
- **Prompts**:静态节(身份/任务规范/安全注意)→ `__DYNAMIC_BOUNDARY__` → 动态节(OS/cwd/日期/git 快照/AGENTS.md 或 CLAUDE.md 内容/已加载工具清单)。指令文件发现:从 cwd 沿祖先链向上收集 `AGENTS.md`、`CLAUDE.md`,根优先,内容 hash 去重,单文件截断 4000 字符、总量 12000。

### 5.7 子代理 / Hook / MCP

- **子代理**:`spawnSubagent({ prompt, allowedTools, maxTurns=32, model })` → 新 Session + 主循环复用(直接调 `runTurn`,传裁剪过的 ToolRegistry)。`allowedTools` 一律剔除 `"agent"`。实现两档:同步 await(简单)与后台作业+manifest 文件(后期)。
- **Hook**:接口 `HookRunner.runPre(name, input)` / `runPost(name, input, result)`。两类实现:TS 函数注册;外部 shell 命令(stdin 传 JSON payload,**退出码 0=放行 / 2=拒绝 / 其他=警告**,对齐 claude-code 协议)。
- **MCP**(M5 之后):仅做 stdio transport,`@modelcontextprotocol/sdk` 客户端;工具名限定为 `mcp__<server>__<tool>`;启动失败/握手失败记为显式 unsupported,不崩溃。

---

## 6. 里程碑开发顺序(严格串行,每个都有验收)

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| **M0 骨架** | 目录 + 全部核心类型 + MockModelClient + loop 骨架 + 1 个 fake 工具 | mock 驱动的 loop 测试绿:纯文本轮、单工具轮、多轮工具链、缺 message_stop 报错、权限拒绝路径 |
| **M1 真模型 + 3 工具** | anthropic.ts、read_file/write_file/bash、REPL(readline + 流式打印) | 真实 API 完成一轮"读文件→总结";Ctrl-C 可中断;流式文本可见 |
| **M2 会话** | Session 持久化/恢复、UsageTracker、`/cost`、`/resume` | 退出重进恢复后:消息完整、`/cost` 数字延续、下一轮正常 |
| **M3 权限 + 命令** | 权限三档 + y/N prompter + 命令规格表 + `/help /model /permissions /clear` | workspaceWrite 模式下 bash 触发 y/N;拒绝时模型收到 isError 结果且能改道 |
| **M4 上下文** | compaction(两种 Summarizer)+ 系统提示词组装(指令文件发现+git 快照)+ edit_file/glob/grep | 造一条超阈值会话验证自动压缩;新目录启动能读到上级 AGENTS.md |
| **M5 扩展工具** | web_fetch(强制 https Upgrade 非 localhost)/web_search/todo/node REPL | 每工具独立单测(本地 http 测试服务器,不碰外网) |
| **M6 深化** | 子代理、hooks、MCP stdio、工具延迟加载(ToolSearch 风格关键词检索)、渲染安全边界 | 子代理无 agent 工具且 32 轮封顶;hook 退出码 2 能拦截工具 |

每个里程碑收尾:更新本 skill 文末「已确定的用户决策」+ 跑 `typecheck && lint && test` + 一个真实场景 smoke。

---

## 7. 避坑清单(每条都是真实踩过的坑)

1. **流式渲染安全边界**:文本增量不能逐字符直接渲染 markdown——缓冲到空行或闭合的 ``` 围栏后再 flush,否则半截表格/代码块渲染成乱码。
2. **流式 tool input 的空 `{}`**:流式协议里 ContentBlockStart 可能带空对象占位、真实参数随后经 JSON 增量到达——不要把占位 `{}` 当成最终参数(官方 SDK 的 finalMessage 模式可绕开,但仍要知道这件事)。
3. **缺 message_stop**:流中断却无 stop 事件时必须显式报错重试,不能静默把半截 assistant 消息入库。
4. **token 估算**:阈值判断用 `字符数/4` 估算足够;但成本展示要用真实 usage。两者别混用。
5. **严格加载**:会话 JSON 加载必须校验 role/block 类型,坏文件报错而不是静默丢弃——静默丢弃会在 resume 时产生 API 400。
6. **Windows 子进程**:spawn bash 类命令注意 `shell` 选项与路径分隔;超时用 kill + `interrupted:true` 结构化返回,不要让进程挂死。
7. **长输出截断**:bash/grep 结果超长必须截断(如 30000 字符)并注明;否则下一轮请求直接爆上下文。
8. **密钥卫生**:credentials 与环境变量永不写入 session 文件与日志;日志输出前 redact。
9. **原子写**:任何 JSON 落盘走 tmp+rename;直接 overwrite 在崩溃时会留半个文件,而坏会话文件会让 resume 全废。
10. **不要过早抽象 provider**:先把 Anthropic 写好,`ModelClient` 接口留好就行;多 provider 是伪需求,接口存在是为 mock 测试与子代理复用。

---

## 8. 测试与验证约定

```
pnpm typecheck && pnpm lint && pnpm test    # 每次行为变更的完成门槛
```

- **loop 测试**只用 MockModelClient + 内存 ToolRegistry,覆盖:纯文本/单工具/多工具链/权限拒绝/hook 拦截/maxTurns/usage 累计。
- **权限测试**表格驱动:5 模式 × required 组合逐格断言。
- **会话测试**:roundtrip(存→载→逐字段相等)+ 坏文件拒绝 + fromSession 恢复用量。
- **工具测试**:临时目录沙箱内真实执行;网络工具用本地测试服务器。
- **smoke**:`--fake-model` 标志跑一遍完整 turn 输出 golden 文件,做回归快照。

---

## 9. 协作约定(AI 必读)

- 用户要求"加个工具/加个命令"时:走 §5.3 检查单与 §6 里程碑所属层,**不新增顶层抽象**,不顺手重构无关代码。
- 拿不准产品决策(命令名、默认权限、存储位置)时给推荐默认并继续,不要停下来问;拿不准**数据格式破坏性变更**(会话 schema、工具输入语义)时必须先问。
- 新增依赖先列理由征求同意(§2 依赖纪律)。
- 每完成一个里程碑,在下方追加一行决策记录;用户推翻本文任何默认时,更新对应章节 + 决策记录。

## 已确定的用户决策

<!-- 格式:- 日期 | 决策 | 理由。按时间倒序。 -->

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
