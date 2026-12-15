# plans/tools.py

## 功能

通用工具服务层（任务 006 s1）。面向「查询 / 预览 / 批量操作 / 指标 / 优化」的纯服务函数，不依赖 FastAPI，供路由层与后续 Agent 工具注册表复用。

- 查询：`search_courses` 复用 `fetch_available_courses` 的原生/本地过滤，再叠加星期、节次范围、学分、余量与分页条件，返回紧凑摘要（课程号/课序号/名称/教师/学分/时间/余量/类别/限制等）。
- 预览：`preview_add` 只读评估加课影响（资格、冲突、加入后指标），不写存储。
- 批量：`add_items`（支持 `replace` 替换全部）、`remove_items`、`replace_item`、`patch_item`；先完成解析与资格校验，再由 store 单次原子写入并生成一条版本快照。写操作均接受 `source`（manual/ai）与 `label`。
- 计划：`list_plans/get_plan/create_plan/duplicate_plan/plan_metrics/analyze_plan/optimize_plan`。
- 版本（s2）：`list_versions`、`get_version`、`restore_version` 转调 store，供路由与 s4 Agent 复用。
- `optimize_plan` 从可选目录取余量大于 0 的候选并调用优化器；`apply=true` 且结果可行时，通过 `store.add_items(replace=True)` 版本化替换计划课程（默认 `source="manual"`，Agent 调用传 `source="ai"`），不可行或无选中课程时不写回并说明原因。
- 无任何真实选课/抢课入口。

## 关系

### 调用 / 引用

- `plans/store.py` — 全部计划读写与设置
- `plans/course_resolver.py` — `resolve_plan_item`、`course_to_item`
- `plans/eligibility.py` — `evaluate_item`、`apply_eligibility`
- `plans/metrics.py` — `compute_metrics`
- `plans/optimizer.py` — `optimize`、`find_conflicts`
- `plans/analysis.py` — `analyze_plan`（别名导入）
- `scraper/courses.py` — `fetch_available_courses`

### 被导入

- `routers/plans.py` — 预览、批量、指标、优化端点调用
- `tests/test_plan_tools.py` — 单元与端点测试

## 关键词

### 异常

- `LoginRequiredError` — 需要已登录教务会话
- `CourseResolutionError` — 课程号/课序号无法解析
- `IneligibleItemError` — 不可选且未强制（附原因列表）；文案声明自动判定为启发式、可能不准确，可使用 force 强制加入并自行判断

### 函数

- `search_courses(client, query)` — 查询并返回紧凑课程摘要
- `preview_add(plan, item, settings)` — 只读加课预览
- `select_preflight(client_id, plan_id, client=None)` — 一键选课只读预检，返回候选/跳过/失败三组清单
- `add_items(client_id, plan_id, requests, replace=False, client=None, source="manual", label="")` — 原子批量加课/替换，单版本
- `remove_items(client_id, plan_id, identifiers, source="manual", label="")` — 原子批量删课，单版本
- `replace_item(..., source="manual", label="")` — 原子替换指定课程并保持位置
- `patch_item(..., source="manual", label="")` — 转调 store 更新锁定/必选/强制
- `create_plan` / `duplicate_plan(..., source, label)` — 新建/复制计划并记版本
- `plan_metrics(client_id, plan_id, week=None)` — 重算资格后返回指标
- `analyze_plan(client_id, plan_id, iterations)` — 计划分析
- `optimize_plan(client_id, plan_id, options, client=None, source="manual", label="优化写回计划")` — 取候选并优化；可行且 `apply=true` 时版本化替换计划
- `list_versions(client_id, plan_id)` / `get_version(...)` / `restore_version(..., source, label)` — 版本历史
- `_matches_query` / `_compact_course` / `_same` / `_ident` / `_slot_end` — 辅助

## 任务 006 s2（版本历史）

- 写操作统一走 store 的原子批量/替换接口，避免多次 CRUD 造成版本碎片与半写。
- 新增 `source`/`label` 透传，AI 调用可标记 `source="ai"`。
- 版本函数改为真实实现，供 s4 Agent 的 `plan_list_versions` / `plan_restore_version` 复用。

## 任务 006 s4（优化写回接通）

- `optimize_plan` 的 `apply=true` 现已接入 s2 版本化写入：可行且非空时
  `store.add_items(..., replace=True, source=source, label=label)`，返回
  `applied=True`；不可行或空结果返回 `applied=False` 并附原因。
- Agent 的 `plan_optimize` 工具传入 `source="ai"`，因此 AI 优化写回可在版本
  历史中查看与回滚。

## 被依赖

<!-- 无已知消费者 -->


## 任务 007 s2（启发式免责声明）

- `IneligibleItemError` 文案追加「自动判定为启发式，可能不准确；可使用 force
  强制加入并自行判断」，与 AI 提示词中的硬/软判定说明保持一致。

## 审查收尾（s6）

- `optimize_plan(apply=true)` 现在保留计划内 `locked/required/forced` 课程，并把这些课程计入
  max_early/max_late/学分约束的已占用部分；候选先经 `evaluate_item` 资格过滤，排除不可选课程。
- 写回使用 `store.add_items(replace=True)`，版本化、可回滚。

## 任务 007 s4（一键选课只读预检）

- 新增 `select_preflight(client_id, plan_id, client=None)`：纯只读，不写计划、不调用任何选课端点。
  拉取当前真实课表（`schedule_items`），按课程号把计划中已在本学期课表里的课程放入 `skipped`；
  其余课程复用 `evaluate_item` 判定余量与冲突，冲突覆盖「候选与当前课表」与「候选与候选」两类。
- 候选按计划顺序依次接受；与已接受候选冲突的后续课程进入 `failed`，保证结果确定、原因可读去重。
- `plans.tools` 现从 `plans.course_resolver` 同时导入 `schedule_items`。
