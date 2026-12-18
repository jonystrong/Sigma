# Sigma 详细文档

> 本文档为原版 README,保留完整的架构说明、开发指南、里程碑与决策记录;新 README 只保留功能概览与快速开始。

![Sigma](./src/assets/sigma.png)

个人 agent CLI(终端 REPL 形态),服务四个场景:日常开发、日常工作、学习、研究。

架构开发遵循 [build-personal-agent skill](.claude/skills/build-personal-agent/SKILL.md)(本仓库的架构宪法),核心理念:**内核纯净、边界适配、fail-honest**。

## 当前状态

**M0-M6 全部里程碑已完成**:会话持久化与恢复、命令规格表、上下文压缩(启发式+模型双 Summarizer)、系统提示词组装(指令文件祖先链+git 快照)、12+ 工具(含 web_fetch/web_search/todo/node_repl/edit_file/glob/grep)、子代理(禁递归+32 轮上限)、hooks(函数+shell 退出码协议)、MCP stdio 接入、工具延迟加载(tool_search)、渲染安全边界。**115 个单测全绿 + 真实 API 验收通过**。

## 架构

```
src/
├── core/          # ★ agent loop:纯编排,零直接 IO
│   ├── types.ts       # AgentEvent / AgentMessage / ContentBlock / TurnSummary
│   ├── loop.ts        # runTurn(session, userInput, deps)
│   └── usage.ts       # UsageTracker(usage 内嵌消息,fromSession 跨会话恢复)
├── model/         # ModelClient 接口 + 实现
│   ├── types.ts       # provider 中立接口
│   ├── anthropic.ts   # 官方 SDK 适配(流式给眼睛、终态给逻辑;system 续接消息合并)
│   └── mock.ts        # 脚本化测试客户端,loop 测试不碰网络
├── tools/         # 工具注册表(延迟加载/tool_search)+ 一文件一工具
├── permissions/   # 三档偏序 + 纯函数 authorize + prompter 接口
├── commands/      # 斜杠命令规格表(单一来源:/help /cost /resume /model /permissions /clear /exit)
├── session/       # Session 模型 + 严格校验存取(zod strictObject,坏文件报错)
├── compaction/    # 上下文压缩:双阈值判定 + 启发式/模型双 Summarizer + 安全切点
├── prompts/       # 系统提示词组装(静态 + 动态边界 + AGENTS.md/CLAUDE.md 祖先链 + git 快照)
├── hooks/         # Pre/PostToolUse:TS 函数档 + shell 退出码协议档(0=放行/2=拒绝)
├── subagent/      # 子代理工具(禁递归 + 32 轮上限 + 独立会话)
├── mcp/           # MCP stdio 客户端(mcp__<server>__<tool>,失败显式跳过)
├── cli/           # REPL、渲染(安全边界按行缓冲)、横幅、prompter
└── index.ts       # 公共出口
```

### 核心铁律

1. **内核纯净**: `core/loop.ts` 不 import 任何 HTTP/终端/文件系统模块,只依赖注入接口(`ModelClient` / `ToolRegistry` / `PermissionPolicy` / `PermissionPrompter`),UI 副作用只经 `onEvent` 回调流出。
2. **事件流单一表达**: 模型产出统一为 `AgentEvent`,渲染层与逻辑层消费同一事件流。
3. **工具 schema 单一来源**: zod 同时生成 API 的 JSON Schema、运行时校验与 TS 类型,禁止手写两份。
4. **权限是纯函数**: `authorize` 无 IO 无状态;未注册工具默认最高档 `dangerFullAccess`。
5. **会话可恢复优先**: usage 内嵌在 assistant 消息上持久化,恢复会话时重建用量账本。
6. **fail-honest**: 事件流缺 `message_stop` 必须抛错;工具失败返回结构化 `isError` 结果;降级如实标注原因。

## 开发

要求 Node.js ≥ 20(推荐 22)与 pnpm。

```bash
pnpm install       # 安装依赖
pnpm dev           # 启动 REPL(M1;凭证见下)
pnpm test          # vitest 单测
pnpm typecheck     # tsc --noEmit
pnpm lint          # eslint(antfu 配置)
pnpm knip          # 未用文件/导出/依赖检查
pnpm smoke         # mock 驱动的完整 turn 冒烟
pnpm ci            # 全部门禁(lint + typecheck + knip + test)
pnpm exec tsx scripts/smoke-real.ts   # 真实 API 验收(读文件→总结)
pnpm exec tsx scripts/probe-gateway.ts # 网关参数兼容性探针
```

技术栈:TypeScript(ESM)+ zod v4 + vitest + @anthropic-ai/sdk;模型接入经 provider 中立的 `ModelClient` 接口,官方 API 与 Anthropic 兼容网关都可接。

## 桌面端(Electron + Vue)

Agent 能力抽离为框架无关的接口层(`src/agent/`:`AgentEngine` 接口 + `createAgentEngine` 工厂),CLI 与桌面端是它的两个宿主;未来任何 UI 只需实现这一层对接。

```bash
pnpm desktop:dev      # 开发(窗口 + 热更新)
pnpm desktop:build    # 构建产物(out/main | out/preload | out/renderer)
pnpm exec electron .  # 运行已构建产物
```

架构:Electron **主进程**托管引擎(文件/子进程/MCP 等全部留在 Node 侧)→ preload `contextBridge` 暴露类型化 `window.sigma` 桥 → **Vue 3 渲染层**(`desktop/renderer/`,无路由无状态库,手写 reactive store)消费 `EngineEvent` 事件流。渲染层永远不直接触 Node,权限 y/N、凭证录入(未配置自动弹窗,token 打码)、模型增删切换、会话列表/恢复全部走引擎接口。

桌面窗口为**无边框自定义标题栏**(单行顶栏:最小化/最大化/关闭按钮、可拖拽区域),窗口/托盘图标用 `src/assets/sigma.png`;**会话标题**由首条用户消息自动压缩生成(零模型调用,超长截断),显示在顶栏与会话列表;顶栏右侧集中 **编辑(撤销/重做/剪贴)菜单、聊天记录搜索、设置(模型与凭证)** 入口;界面支持**明暗主题切换**(记忆偏好);会话侧栏支持**删除**(二次确认,删除当前会话自动重置),右边缘可**拖拽调宽**(180–460px,双击恢复 240px,宽度记忆在 localStorage);对话区限宽 960px 居中,正文基准字号 14px。

**产物预览**:右侧工具面「产物」标签页把会话内工具写入的文件(变更记录聚合)按扩展名归类为 页面/图片/视频/代码,支持类型筛选与一键预览:html 经 `resolve-browser-preview` 打开到内置 webview(路径限工作区内且必须存在),图片/视频走 `sigma:read-workspace-media` 以 data URL 内嵌渲染(扩展名白名单 + 64MB 上限,超出提示用系统打开),其余走高亮文本预览;已删除的产物置灰不可预览。

**样式主题**:标题栏「样式主题」下拉切换外观,内置 春·樱语/夏·沧浪/秋·枫火/冬·霜雪/亮色玻璃/暗色星空 六个预设,并支持自定义主题文件(`~/.sigma/themes/*.css`,格式规范独立成 skill `.claude/skills/sigma-theme/SKILL.md` 供 AI 直接生成)。注入链路:`sanitizeThemeCss` 逐条清洗(`:root` 变量提升、其余规则包进 `@scope (.app) to (.chat-col)` 并加 `#app` 前缀、丢弃 @import 与非 data: url、选择器含 `.chat-col` 整条丢弃)→ 全局 `<style>` 挂载;主对话区 `.chat-col` 由 `.theme-locked` 把原始调色板钉死,主题变量与规则结构上都进不了主对话框。

### 桌面端的模型配置页

模型配置面板按入口(供应商)管理,每个入口包含:名称 / 备注 / 官网链接 / **API Key(必填,显隐切换)** / 请求地址 / 模型列表(手动添加 + **一键获取** `GET /v1/models`,不支持时提示手动填)/ **模型映射**(显示名 → 实际 id,选择器展示映射名)/ **默认兜底模型**(主模型回合失败且非认证/非中断时,引擎自动回滚半截内容并**重试一次**,完成后恢复主模型)。操作:保存 / 启用 / 删除,启用与保存即时重建客户端。

打包安装器(electron-builder/dmg/nsis)尚未引入,当前以 `desktop:dev` / `electron .` 方式运行。

## 运行(REPL)

```bash
pnpm dev                                   # 或:pnpm dev -- --model <id> --base-url <url> --permission-mode <mode>
```

界面基于 [Ink](https://github.com/vadimdemedes/ink)(React 终端渲染):盒式启动横幅(会话/模型/权限/目录/git/凭证/工具面)、流式正文与灰色 thinking、工具调用 ✓✗ 状态行(含耗时与结果预览)、思考中 spinner、每轮提示符上方状态行(会话 · 消息数 · 上下文估算 · 分支)、权限 y/N 盒。

- 凭证(唯一认证方式,REPL 内直接配置):
  - **首次启动未配置时,界面会引导你依次输入 authToken(输入打码)与 baseURL**(回车用默认 `https://open.bigmodel.cn/api/anthropic`),写入 `~/.sigma/credentials.json` 并立即生效
  - 之后随时用 **`/login`** 重新配置;也可以手工编辑该文件:`{ "authToken": "<令牌>", "baseURL": "https://open.bigmodel.cn/api/anthropic" }`
  - baseURL 解析优先级:`--base-url` > `config.json` > `credentials.json`
- 模型自定义:`/model` 查看;`/model add <id>` 把模型加进自己的列表(存 `config.json` 的 `models`);`/model remove <id>` 移除;`/model <id>` 直接切换并持久化。当前模型解析优先级:启动参数 > `config.json` 的 `model` > 默认 `claude-opus-5-5`。
- 配置文件:`~/.sigma/config.json`,形如 `{"model": "glm-5.3-flash", "models": ["你添加的模型..."], "permissionMode": "workspaceWrite"}`。
- 权限:默认 `workspaceWrite`;bash(危险级)每次 y/N 确认,拒绝时模型会收到错误结果并自行改道。
- 交互:回车发送;回合中 Ctrl-C 中断当前回合(半截回复按契约丢弃);空闲时 Ctrl-C 或 `/exit` 退出。

已知限制:

- REPL 需要真实 TTY;非交互场景用 `pnpm exec tsx scripts/smoke-real.ts` 或一次性脚本。
- 认证只走 `~/.sigma/credentials.json`(不引导 Anthropic 平台登录/API key 注册流程);网关兼容性以智谱 bigmodel 实测为准,`thinking` / `output_config` / `cache_control` 参数均被容忍,模型名需用网关侧 id(如 `glm-5.3-flash`)。
- 部分网关把模型推理以 `<thinking>` 文本标签混入正文,Sigma 原样显示(不做隐藏转换);官方 Claude API 走标准 thinking 块,渲染为灰色流式文本。
- MCP:在 `~/.sigma/mcp.json` 配置 `{"mcpServers": {"<名>": {"command": "...", "args": [...]}}}`,启动失败会显式跳过不崩溃;MCP 工具按最高权限档处理。
- hooks:shell 退出码协议(0=放行 / 2=拒绝 / 其他=警告)已在 `ShellHookRunner` 实现并测试,REPL 的 hook 配置入口暂未开放。

## 里程碑

按 skill §6 串行推进,每步有验收标准:

- [x] **M0 骨架**: 目录 + 全部核心类型 + MockModelClient + runTurn + echo 工具;mock 驱动测试覆盖纯文本轮/单工具轮/多轮工具链/缺 message_stop 报错/权限拒绝/hook 拦截/maxTurns/usage 累计
- [x] **M1 真模型 + 3 工具**: anthropic.ts 适配(流式给眼睛、终态给逻辑;thinking 块原样回传)、read_file/write_file(原子写+工作区限制)/bash(超时树杀+结构化输出)、REPL(Ctrl-C 中断当前轮、启动横幅、`/help` 命令提示、工具 ✓✗ 状态行、回合摘要)、最小 y/N prompter
- [x] **M2 会话**: 每回合自动保存(原子写)、严格校验恢复(zod strictObject,未知字段/角色一律报错)、`/cost`、`/resume`(消息与用量一并恢复)
- [x] **M3 权限 + 命令**: 命令规格表单一来源(帮助文本/解析/分发全从一张表生成)、`/help /model /permissions /clear`
- [x] **M4 上下文**: compaction(消息数&token 双阈值,启发式+模型两种 Summarizer,切点只落纯文本 user 消息)、系统提示词组装(`__DYNAMIC_BOUNDARY__` + AGENTS.md/CLAUDE.md 祖先链去重截断 + git 快照)、edit_file/glob/grep
- [x] **M5 扩展工具**: web_fetch(强制 https,回环需显式放行)、web_search(端点可注入)、todo(持久化 ~/.sigma/todos.json)、node_repl(树杀超时)
- [x] **M6 深化**: 子代理(禁递归+32 轮封顶)、hooks(函数档 + shell 退出码 0/2/其他 协议)、MCP stdio(延迟载入、失败显式跳过)、tool_search 延迟加载、按行渲染安全边界

## 决策记录

产品与架构决策统一记录在 skill 文末的[「已确定的用户决策」](.claude/skills/build-personal-agent/SKILL.md)节(项目内与全局 `~/.claude` 两份副本保持同步)。
