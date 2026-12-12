# Sigma

个人 agent CLI(终端 REPL 形态),服务四个场景:日常开发、日常工作、学习、研究。

架构开发遵循 [build-personal-agent skill](.claude/skills/build-personal-agent/SKILL.md)(本仓库的架构宪法),核心理念:**内核纯净、边界适配、fail-honest**。

## 当前状态

**M0 骨架已完成**:核心类型 + agent loop + MockModelClient + 工具注册表 + 权限纯函数,32 个单测与 mock 冒烟全部通过。尚未接入真实模型(M1 起步)。

## 架构

```
src/
├── core/          # ★ agent loop:纯编排,零直接 IO
│   ├── types.ts       # AgentEvent / AgentMessage / ContentBlock / TurnSummary
│   ├── loop.ts        # runTurn(session, userInput, deps)
│   └── usage.ts       # UsageTracker(usage 内嵌消息,支持跨会话恢复)
├── model/         # ModelClient 接口 + 实现
│   ├── types.ts       # provider 中立接口(core 不感知 Anthropic/网关差异)
│   └── mock.ts        # 脚本化测试客户端,loop 测试不碰网络
├── tools/         # 工具注册表 + 各工具实现(一文件一工具)
├── permissions/   # 三档偏序 + 纯函数 authorize + prompter 接口
├── session/       # Session 模型(持久化/恢复在 M2 落地)
├── compaction/    # 上下文压缩(M4)
├── hooks/         # Pre/PostToolUse hook(M6 完整实现)
└── index.ts       # 公共出口
```

未来目录(随里程碑落位):`prompts/`(M4)、`commands/`(M3)、`subagent/` 与 `cli/`(M1/M6)。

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
pnpm test          # vitest 单测
pnpm typecheck     # tsc --noEmit
pnpm lint          # eslint(antfu 配置)
pnpm knip          # 未用文件/导出/依赖检查
pnpm smoke         # mock 驱动的完整 turn 冒烟
pnpm ci            # 全部门禁(lint + typecheck + knip + test)
```

技术栈:TypeScript(ESM)+ zod v4 + vitest;模型接入经 provider 中立的 `ModelClient` 接口,首个实现为 Anthropic SDK(M1)。

## 里程碑

按 skill §6 串行推进,每步有验收标准:

- [x] **M0 骨架**: 目录 + 全部核心类型 + MockModelClient + runTurn + echo 工具;mock 驱动测试覆盖纯文本轮/单工具轮/多轮工具链/缺 message_stop 报错/权限拒绝/hook 拦截/maxTurns/usage 累计
- [ ] **M1 真模型 + 3 工具**: anthropic.ts 适配、read_file/write_file/bash、REPL(readline + 流式打印)
- [ ] **M2 会话**: 持久化/严格校验恢复、`/cost`、`/resume`
- [ ] **M3 权限 + 命令**: y/N prompter、斜杠命令规格表(`/help /model /permissions /clear`)
- [ ] **M4 上下文**: compaction(启发式 + 模型两种 Summarizer)、系统提示词组装、edit_file/glob/grep
- [ ] **M5 扩展工具**: web_fetch/web_search/todo/node REPL
- [ ] **M6 深化**: 子代理、hooks(含 shell 退出码协议)、MCP stdio、工具延迟加载

## 决策记录

产品与架构决策统一记录在 skill 文末的[「已确定的用户决策」](.claude/skills/build-personal-agent/SKILL.md)节(项目内与全局 `~/.claude` 两份副本保持同步)。
