# 007 — 实现报告

## 范围

- 基本要求：PlanSettings 扩展、默认值、侧边栏表单、词条编辑、客户端持久化。
- 两层资格判定：仅余量与时间冲突为硬性；专业、年级、校区、词条与方向为软提示。
- AI 提示词：按客户端注入基本要求，固定加入候选课表/临时展示课表约定与 force 免责说明。
- 分析设置：只保留 12 节作息与换校区用时；默认作息改为四川大学作息表。
- 预制课程：当前课表必修课默认 prefab，可手动取消；新建计划只带入预制课程。
- 一键选课：只读预检 + 前端逐门真实提交、随机间隔、验证码暂停、结果清单。

## 变更的代码区域

后端：
- models/schemas.py、config.py、plans/store.py、plans/course_resolver.py、routers/plans.py
- plans/eligibility.py、plans/tools.py、ai/prompt.py（新增）、ai/agent.py
- tests/test_eligibility.py、test_ai_prompt.py（新增）、test_ai_agent.py、test_plan_store.py、test_plans_api.py、test_plan_tools.py、test_analysis.py

前端：
- api/client.ts、components/AiSidebar.tsx、pages/PlansPage.tsx、hooks/usePlans.ts
- components/ChipEditor.tsx（新增）、components/BasicRequirementsForm.tsx（新增）
- hooks/useOneClickSelect.ts（新增）

文档：对应源码摘要、tasks/007 报告，以及 knowledge 架构/模块设计/背景/规范。

## 验证

- 后端测试：`cd 选课工具/backend && python -m unittest discover -s tests` → **Ran 232 tests, OK**。
- 前端构建：`cd 选课工具/frontend && npm run build` → 退出码 0。
- 前端 lint：`npm run lint` → 退出码 0，仅 LoginPage/CoursesPage 既有 exhaustive-deps warning，本次改动文件无新增告警。
- 摘要校验：`omd summary check --sub 选课工具` → 无问题。
- 安全边界：AI 工具白名单未新增任何 select/grab 工具；预检端点为只读，未调用 `/api/courses/select-batch`；一键选课仅由用户在前端确认后触发。
- 真实操作声明：实现与验证过程中未登录真实教务、未访问真实网络、未调用真实选课/抢课接口，未改动任何真实课表。

## 测试结果

- **测试环境**：项目外的系统临时目录；计划存储与 AI 配置由测试指向临时路径。
- **用例执行**：

| 编号 | 场景 | 结果 | 备注 |
|------|------|------|------|
| 1 | 旧设置 JSON 兼容与新字段默认值 | 通过 | test_plan_store / test_plans_api |
| 2 | 当前课表预置与新建计划的预制过滤 | 通过 | prefab=true 仅必修 |
| 3 | 硬/软资格判定分层 | 通过 | 专业限制不再硬阻断 |
| 4 | 基本要求软提示与提示词长度上限 | 通过 | test_eligibility / test_ai_prompt |
| 5 | Agent 注入基本要求与免责说明 | 通过 | test_ai_agent |
| 6 | 预检过滤已选、已选冲突、候选间冲突 | 通过 | test_plan_tools |
| 7 | 预检未登录/计划不存在/教务失败 | 通过 | 401/404/502 |
| 8 | 全套后端回归 | 通过 | 232 tests OK |
| 9 | 前端构建与 lint | 通过 | build/lint 退出码 0 |

- **不可修复的失败**：无。
- **项目残留检查**：已确认项目目录无测试残留；`git status` 仅包含本任务源码、摘要、知识库与任务状态文件。

## 遇到的问题

- **已忽略的问题**：前端暂无单元测试框架，`useOneClickSelect` 的队列、验证码与取消逻辑只能通过 TypeScript 构建、lint 与代码审查验证；真实提交流程未实测。
- **导致停下的问题**：无。

## 指导完成情况

- proposal §3 的后端契约、默认值、预制逻辑、两层判定、提示词注入、侧边栏表单、精简分析设置、预检端点与前端一键选课均已落地。
- proposal §4 的约束均遵守：未新增依赖、未改抢课流程、未把真实选课暴露给 AI、基本要求只作软提示。
- 计划残留风险：真实课表的 `remaining` 是快照，预检与提交时的余量可能不同；最终以逐门提交结果为准；前端取消不能中断已经发出的单门请求。

## 补充实现（审查后）

审查发现两处需要补强，已追加 s7 至 s9 并完成：

- **换校区用时接入分析**：`PlanSettings.campus_transfer_minutes` 之前只保存与展示，分析未使用。现在 `analysis.py` 按星期收集时间段，对相邻且周次重叠、校区不同的课程计算间隔；小于换校区用时则在 `PlanAnalysis.notes` 追加可读提示。压力公式与概率语义未改，既有数值不受影响。新增 4 个分析测试。
- **设置保存合并**：`BasicRequirementsForm` 与 `PlansPage` 之前都保存整份 `PlanSettings`，存在未保存草稿互相覆盖旧字段的窗口。现在两个表单都以最新服务端设置为底，只覆盖各自负责的字段；设置未加载时回退为保存当前草稿。
- **验证**：后端 `236 tests OK`；前端 `npm run build` 与 `npm run lint` 退出码 0，仅既有 LoginPage/CoursesPage 警告。
- **残留风险**：合并底稿取自 React Query 缓存；若另一面板刚保存且重新拉取尚未完成，理论上仍可能以略旧缓存为底，但已不会跨表单覆盖字段。前端仍无单元测试框架，合并逻辑以构建、lint 与代码审查验证。
