# Sigma

![Sigma](./src/assets/sigma.png)

**Sigma** 是一个个人 agent:同一套 agent 内核,两种宿主形态：**终端 REPL(CLI)** 与 **桌面应用(Electron + Vue 3)**,服务四个场景:**日常开发、日常工作、学习、研究**。

架构遵循 [build-personal-agent skill](.claude/skills/build-personal-agent/SKILL.md)(仓库的架构宪法),核心理念:**内核纯净、边界适配、fail-honest**。

> 完整的架构说明、开发指南、里程碑与决策记录见 [INFORM.md](./INFORM.md)。

## 功能总览

**Agent 内核**

- 纯编排 agent loop:内核零直接 IO,依赖注入 `ModelClient` / `ToolRegistry` / `PermissionPolicy`,一切副作用经事件流(`AgentEvent`)流出
- 12+ 内置工具:`read_file` / `write_file` / `edit_file` / `bash` / `glob` / `grep` / `web_fetch` / `web_search` / `todo` / `node_repl` / `memory_search` / `memory_read`,外加 `tool_search` 延迟加载
- 会话持久化与恢复:每回合原子写,严格校验恢复,`/resume` 连消息带用量一并还原
- 上下文压缩:消息数 & token 双阈值判定,启发式 + 模型双 Summarizer,安全切点
- 权限门禁:三档偏序纯函数授权,危险操作(bash 等)y/N 逐次确认
- 治理(governance):边界门禁、命令风险分级、审计
- 扩展机制:子代理(禁递归 + 32 轮上限)、hooks(TS 函数档 + shell 退出码协议)、MCP stdio 接入

**桌面端(Electron + Vue 3)**

- Agent 能力抽离为框架无关接口层(`src/agent/`),CLI 与桌面端是同一引擎的两个宿主
- 无边框自定义标题栏;会话标题由首条消息自动压缩生成(零模型调用)
- 会话侧栏:列表 / 恢复 / 删除(二次确认)、右缘拖拽调宽、宽度记忆
- 工作区文件浏览、文件预览、变更追踪(变更列表 + diff 视图)
- 产物预览:会话生成的文件按 页面/图片/视频/代码 归类,右侧「产物」面板一键预览(html 内置浏览器、图片/视频内嵌播放、代码高亮)
- 样式主题:内置 春·樱语/夏·沧浪/秋·枫火/冬·霜雪/亮色玻璃/暗色星空 六个预设,支持自定义主题文件(`~/.sigma/themes/*.css`,格式见 sigma-theme skill);主对话框样式锁定不受主题影响
- 工具调用与授权:权限授权对话框(GrantDialog)、工具侧栏
- 斜杠命令弹出:输入 `/` 自动弹出命令面板(前缀过滤,↑/↓ 选择,Enter 执行);`/model` 进入模型列表,同样上下键选择;直接输入斜杠命令(如 `/compact`)在本地执行,不进模型上下文
- 模型配置:按供应商入口管理,API Key 显隐、一键获取模型列表(`GET /v1/models`)、模型映射、默认兜底模型(主模型失败自动回滚半截内容并重试一次)
- 明暗主题切换(记忆偏好)、聊天记录搜索、编辑菜单

**CLI REPL(Ink)**

- 盒式启动横幅(会话 / 模型 / 权限 / 目录 / git / 凭证 / 工具面)
- 流式正文 + 灰色 thinking、工具调用 ✓✗ 状态行(含耗时与结果预览)
- 斜杠命令:`/help` `/model` `/login` `/permissions` `/cost` `/compact`(手动压缩上下文) `/skill`(列出/添加指引) `/resume` `/continue` `/clear` `/exit`
- 回合中 Ctrl-C 中断当前回合;空闲时 Ctrl-C 或 `/exit` 退出

## 界面预览

| 桌面端主界面 | CLI REPL |
| --- | --- |
| ![桌面端主界面](docs/screenshots/desktop-main.png) | ![CLI REPL](docs/screenshots/cli-repl.png) |

| 工具侧栏 / 工作区文件 | 变更追踪 |
| --- | --- |
| ![工具侧栏](docs/screenshots/desktop-tools.png) | ![变更追踪](docs/screenshots/desktop-changes.png) |

| 模型配置 | |
| --- | --- |
| ![模型配置](docs/screenshots/desktop-model-config.png) | |

> 截图文件放在 `docs/screenshots/` 下,文件名与上方引用一致,获取方式见 [docs/screenshots/README.md](docs/screenshots/README.md)。

## 快速开始

要求 Node.js ≥ 20(推荐 22)与 pnpm。

```bash
git clone https://github.com/jonystrong/Sigma.git
cd Sigma
pnpm install

# CLI REPL
pnpm dev

# 桌面端(开发模式,窗口 + 热更新)
pnpm desktop:dev
```

**凭证配置(唯一认证方式):** 首次启动未配置时,界面会引导你依次输入 authToken(输入打码)与 baseURL(回车用默认 `https://open.bigmodel.cn/api/anthropic`),写入 `~/.sigma/credentials.json` 并立即生效;之后随时用 `/login`(CLI)或设置面板(桌面端)重新配置。

**模型配置:** `/model` 查看与切换,`/model add <id>` 添加,持久化在 `~/.sigma/config.json`;模型接入经 provider 中立的 `ModelClient` 接口,官方 Claude API 与 Anthropic 兼容网关(默认按智谱 bigmodel 实测)都可接。

## 开发

```bash
pnpm dev            # 启动 CLI REPL
pnpm desktop:dev    # 启动桌面端开发模式
pnpm desktop:build  # 构建桌面端产物(out/main | out/preload | out/renderer)
pnpm test           # vitest 单测(115 个)
pnpm lint           # eslint(antfu 配置)
pnpm typecheck      # tsc --noEmit
pnpm knip           # 未用文件/导出/依赖检查
pnpm ci             # 全部门禁(lint + typecheck + knip + test)
```

技术栈:TypeScript(ESM)+ zod v4 + vitest + @anthropic-ai/sdk + Electron + Vue 3 + Ink。

## 架构速览

```
src/
├── core/          # ★ agent loop:纯编排,零直接 IO
├── model/         # ModelClient 接口 + anthropic 适配 + mock 测试客户端
├── tools/         # 工具注册表(延迟加载)+ 一文件一工具
├── permissions/   # 三档偏序 + 纯函数 authorize
├── commands/      # 斜杠命令规格表(单一来源)
├── session/       # Session 模型 + 严格校验存取
├── compaction/    # 上下文压缩:双阈值 + 双 Summarizer
├── prompts/       # 系统提示词组装(指令文件祖先链 + git 快照)
├── hooks/         # Pre/PostToolUse:TS 函数档 + shell 退出码协议档
├── subagent/      # 子代理(禁递归 + 32 轮上限)
├── mcp/           # MCP stdio 客户端
├── agent/         # 框架无关引擎接口层(CLI 与桌面端的共同底座)
├── governance/    # 边界门禁 + 命令风险 + 审计
├── memory/        # 记忆存取(memory_search / memory_read)
└── cli/           # REPL、渲染、横幅、prompter

desktop/           # Electron 宿主:主进程托管引擎 → contextBridge → Vue 3 渲染层
```

核心铁律与各模块详细说明见 [INFORM.md](./INFORM.md)。
