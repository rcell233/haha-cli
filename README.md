# haha-cli

独立抽取自 [cc-haha](https://github.com/NanmiCoder/cc-haha) 的 **纯 CLI 版 Claude Code 工作台**。去掉了桌面端（Electron）、文档站点、IM adapters 服务等非 CLI 内容，作为独立项目独立迭代。

## 运行

```bash
bun install
./bin/claude-haha          # 交互式 TUI
./bin/claude-haha -p "..."  # 非交互模式
```

需要 [Bun](https://bun.sh) ≥ 1.3。CLI 直接以 bun 运行 TypeScript 源码（入口 `src/entrypoints/cli.tsx`），无需构建步骤。

## 构建独立可执行文件（可选）

```bash
bun run build:bin   # 产出 ./bin/haha（约 115MB，单文件、免 bun 运行时）
./bin/haha -p "..."
```

通过 `bun build --compile` 实现：入口 `bin/entry-bundle.ts` 先加载 `preload.ts`（注入 `MACRO` 全局）再动态引入 CLI 主入口；`--feature=TRANSCRIPT_CLASSIFIER` 与 `bin/claude-haha` 的运行时行为一致；未安装的可选依赖（Bedrock/Vertex/sharp/OTel exporters 等，均为运行时懒加载）以 `-e` 排除。

## 与上游 cc-haha 的差异

- 仅保留 CLI 及其运行所需的支持代码（`src/`、`bin/`、`stubs/`、`runtime/`、测试）。
- 移除 `desktop/`、`site/`、`docs/`、`release-notes/`、CI/质量门禁脚本。
- `adapters/` 仅保留被 `src/server` 引用的协议/公共模块（后续将随 server 层裁剪一并移除）。

## 相对上游的核心改动（已完成）

1. **配置体系独立** ✅：不再使用 `~/.claude`，配置目录默认 `~/.haha`（可用 `HAHA_CONFIG_DIR` 覆盖），全局配置 `~/.haha.json`，所有环境变量改为 `HAHA_*` 前缀（如 `HAHA_BASE_URL`、`HAHA_API_KEY`、`HAHA_MODEL`），与官方 Claude Code 完全隔离、互不干扰。
2. **原生多供应商** ✅：供应商注册表存于 `~/.haha/providers.json`（v2 schema），每个供应商可配置任意数量模型（不限固定角色槽）。在 CLI 内用 `/provider` 交互式管理，列表页直接对焦点供应商操作：`Enter` 切换、`e` 设置、`m` 换模型、`t` 连通性测试、`d` 删除、`a` 新增；设置页是单屏表单（模型 / 小模型 / 模型列表 / 名称 / Base URL / API Key / 协议 / 测试 / 删除），协议按 `Enter` 原地循环；新增和编辑供应商都是一页填完，不是逐步向导。`/model` 会列出当前供应商的全部模型并把选择持久化回注册表。首次启动自动迁移旧版桌面端 `cc-haha/providers.json` 配置。
3. **Auto mode 默认开启** ✅：auto mode（分类器自动批准工具调用）现在是默认权限模式，不需要 `--permission-mode auto` 或 `--enable-auto-mode`，也没有启动时的 opt-in 弹窗。分类器默认跑在当前供应商的主模型上（`/model` 选什么就用什么），可在 `/config` 里交互式开关并单独指定分类器模型（下拉只列出当前供应商的模型）。对应设置项写在 `~/.haha/settings.json` 的 `autoMode.enabled` / `autoMode.model`；`autoMode.enabled: false`、`permissions.defaultMode` 或 `--permission-mode` 都可以覆盖默认行为。项目级 settings 只能关闭、不能打开 auto mode。
4. **进程内协议转换** ✅：OpenAI Chat Completions / Responses 协议直接在 CLI 进程内转换（SDK fetch 层拦截 `/v1/messages`，请求与 SSE 流双向转换），不再启动任何本地代理进程；子进程/子代理通过环境变量继承路由配置。

> 说明：官方 Anthropic OAuth 登录（claude.ai 订阅账号）相关代码保留在仓库中但不再维护和测试，本仓库以第三方 API 供应商模式为准。

## 快速开始（配置供应商）

启动 TUI 后输入 `/provider`，按 `a` 打开新增表单——名称、Base URL、协议、API Key、模型列表、默认模型全在一页上，`↑↓` 换行、`←→` 切换协议和默认模型、`Enter` 到下一行。协议会按 Base URL 自动预填（改过就不再覆盖）；模型行留空按 `Enter` 会去拉 `/v1/models`，拉不到再手填（逗号或空格分隔）。最后在 `Create and activate` 上回车即创建并激活，小模型默认与默认模型相同。之后用 `/model` 或列表页的 `m` 切换模型。

## 测试

```bash
bun test
```

注：个别测试对运行环境敏感（如以 root 运行时无法创建只读目录、依赖用户 zshrc 的 PATH 探测），失败与代码无关。
