# 006 实现报告 — AI 选课工具与对话

## 1. 概述

一次任务、六阶段完成 AI 选课：通用工具层、计划版本历史、加密多上游设置、后端 Agent 循环（原生 tools + SSE + askUser）、全局侧边栏、真实 DeepSeek 端到端验收。AI 只操作模拟课表，工具注册表不含真实选课/抢课。

## 2. 变更规模

| 模块 | 主要文件 | 行数/变化 |
|------|---------|----------|
| 工具层 | `plans/metrics.py` 86、`plans/optimizer.py` 241、`plans/tools.py` 511 | 新增约 838 |
| 版本历史 | `plans/store.py` | +320 |
| 加密上游 | `ai/crypto.py` 165、`ai/providers.py` 473、`routers/ai.py` 380 | 新增约 1018 |
| Agent | `ai/agent.py` 1369 | 新增 |
| 前端 | `AiSidebar.tsx` 484+、`useAi.ts` 412、`SettingsPage.tsx` 391+、`client.ts` +285 | 新增/修改约 1600 |
| 其他 | schemas +197、routers/plans +191、config +51 | 约 440 |
| 测试 | 新增 5 个测试文件 | 约 700 |

合计源码净增约 **5200–5700 行**（不含摘要/报告）。

## 3. 与提案 §5 的漂移

提案估算 3500–4700 行。实际约 5200–5700 行，相对上限约 +11%~+21%，相对下限约 +49%~+63%。主要来自 Agent 状态机（1369 行）、SSE/工具注册表与前端侧边栏细节；未发现范围外功能扩张（未接真实选课、未加 JSON 降级）。

## 4. 测试结果（T1–T10）

- 后端：`python -m unittest discover -s tests` → **192 tests OK**。
- 前端：`npm run build` 通过；`npm run lint` 0 error（既有 7 条 warning）。
- T4 加密：主密钥目录 0700、文件 0600；加解密往返正确；响应只含 `has_api_key`。
- T6 Agent（mock）：普通回复、多工具、最大轮次、askUser 暂停/回答/聊聊、无上游、不支持 tools、注册表白名单。
- **T8 真实 DeepSeek E2E**（Key 仅环境变量，临时配置）：
  - 上游探测 `supports_tools=true`；公开接口无 Key；
  - ask_user 暂停并成功恢复；
  - 通用工具组合构造计划：`evening_free_weekdays=[1..7]`、`total_early=0`、`total_late=0`、`total_credit=12`；
  - 满员课默认 422，`force=true` 成功，`forced=true/selectable=false` 且有原因；
  - 版本 3 条，回滚成功；
  - 「最有趣代理」：模型选择通识 + 热度代理，并明确声明无真实评分数据。
- T9 安全：仓库 `sk-` 扫描无命中；工具表 18 项，无 `select`/`grab`。
- T10 可用性实测：由独立 subagent 完成，验证以上场景并发现问题，见第 5 节。

## 5. T10 发现与 s6 修复

高严重度：

1. **优化器忽略锁定/必选/强制课程**：`apply=true` 全量替换会丢课。已修复：保留 pinned 课程、将其计入约束占用，并新增测试。
2. **优化候选未做资格过滤**：可能写回不可选课程。已修复：候选先经 `evaluate_item`，排除不可选。
3. **侧边栏不渲染 Markdown**：已修复：新增轻量 Markdown（粗体/标题/列表/表格/代码块），无新依赖。

低成本 UX 修复：

- 「聊聊这一点」允许空文本，使用默认讨论语。
- 流式回复增加「停止」按钮。
- Base URL 提示改为「不带 /chat/completions」。

未在 s6 处理（记录为后续改进）：

- 工具结果体积大（`plan_add_items`/`plan_optimize` 返回完整 Plan），接近 8000 字符截断。
- 优化结果缺少逐项剪枝解释。
- 设置页连接测试结果不持久化、不能保存前测试。
- 版本历史不能展开查看快照内容。
- 侧边栏无「会话不持久化」提示；多 worker 部署会话分裂。
- 没有只读 `plan_preview_add` 工具，模型需试加后依赖错误提示。

## 6. 安全声明

- 测试 Key 仅通过 `DEEPSEEK_API_KEY` 环境变量注入，未写入仓库、文档、日志或提交；仓库扫描无命中。
- 上游 Key 以 Fernet 加密落盘，主密钥文件 0600；接口只返回 `has_api_key`。
- 工具注册表白名单硬编码，加载时自检；不含真实选课/抢课。

## 7. 遗留

- 真实浏览器可视化点验未做（受登录/环境限制），以 build + 契约 + 真实模型 API 验证替代。
- 建议用户测试后作废并重新生成 DeepSeek Key。
