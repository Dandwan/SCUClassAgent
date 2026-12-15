# 005 实现报告 — 模拟课表与分析

## 1. 变更文件

### 后端（新增）

| 文件 | 行数 |
|------|------|
| `backend/plans/__init__.py` | 5 |
| `backend/plans/weeks.py` | 113 |
| `backend/plans/store.py` | 483 |
| `backend/plans/course_resolver.py` | 109 |
| `backend/plans/eligibility.py` | 160 |
| `backend/plans/analysis.py` | 501 |
| `backend/routers/plans.py` | 271 |
| `backend/tests/test_weeks.py` | — |
| `backend/tests/test_plan_store.py` | — |
| `backend/tests/test_plans_api.py` | — |
| `backend/tests/test_analysis.py` | — |
| `backend/tests/test_eligibility.py` | 105 |

### 后端（修改）

- `backend/models/schemas.py`：+221 行（Plan 系列模型、资格字段、`PlanItemEligibility`、`force`）。
- `backend/config.py`：+75 行（存储目录、分析参数、默认作息与权重）。
- `backend/main.py`：+2 行（挂载 `plans.router`）。

### 前端（新增）

- `frontend/src/utils/clientId.ts`（44 行）
- `frontend/src/hooks/usePlans.ts`（185 行）
- `frontend/src/pages/PlansPage.tsx`（956 行）

### 前端（修改）

- `frontend/src/api/client.ts`：+229 行（X-Client-Id、Plan 类型与 API、`ApiError` 导出）。
- `frontend/src/components/ScheduleGrid.tsx`：+73 行（冲突高亮、`GridCourse` 兼容 PlanItem）。
- `frontend/src/pages/CoursesPage.tsx`：+100 行（模拟课表目标计划、加入与强制加入）。
- `frontend/src/components/CourseCard.tsx`：+29 行（`onAddToPlan`）。
- `frontend/src/App.tsx`：+3 行（`/plans` 路由）。
- `frontend/src/components/Layout.tsx`：+3 行（导航）。
- `frontend/src/utils/courseCache.ts`：+2/-2（仅修复 TS 6 严格构建的未使用符号，无行为变化）。

## 2. 与提案 §5 的漂移

- 提案估算源码净增 **2200–2900 行**；实际新增文件约 **3092 行**、修改文件新增约 **699 行**，合计约 **3790 行**，超出估算上限约 **31%**。
- 主要超限文件：
  - `plans/analysis.py` 501 行（估算 230–300，超出约 67%–118%）。
  - `plans/store.py` 483 行（估算 170–220，超出约 120%）。
  - `PlansPage.tsx` 956 行（估算 470–620，超出约 54%–103%）。
- 超限主要来自：类型标注、模块/函数文档、资格判定与架构拆分、设置面板与图表细节；未发现范围扩张到 LLM/真实选课。按提案红线此处如实上报，未为压缩行数牺牲可读性。

## 3. 测试结果（T1–T10）

| 用例 | 结果 |
|------|------|
| T1 周次解析 | 通过（`test_weeks.py`） |
| T2 存储 CRUD/原子写/损坏恢复/隔离 | 通过（`test_plan_store.py`） |
| T3 分析正确性/固定种子 | 通过（`test_analysis.py`） |
| T4 后端 API 契约 | 通过（`test_plans_api.py`，含 422/409/404） |
| T5 前端构建 | 通过：`npm run build`（tsc -b + vite） |
| T6 Lint | 通过：`npm run lint` 0 error（7 条既有 warning） |
| T7 页面联调 | 未完成真实浏览器/登录端到端；仅构建与后端契约冒烟，记为遗留 |
| T8 越界检查 | 通过：未改 `routers/courses.py` 选课/`grab.py`/代理；无 LLM；无临时脚本入库 |
| T9 摘要同步 | 通过：12 份摘要经 `omd edit` 提交 |
| T10 资格与强选 | 通过：`test_eligibility.py` + `test_ineligible_requires_force` |

后端全量：`python -m unittest discover -s tests` → **Ran 71 tests, OK**。

## 4. 关键实现决定

- 资格判定为启发式：硬性条件仅「可选目录余量 ≤ 0」与「计划内时间冲突」；专业限制用 `restriction` 文本与 `my_major`/开课院系匹配，无法判断时只提示不误判。
- `force=true` 只跳过资格判定，不跳过课程存在性；未知课程即使强制仍 422。
- 分析概率：`forced`/`schedule`/`locked`/`required` → 1.0；不可选且未强制 → 0.0；其余 `remaining/capacity`。
- 强制项在课表、课程项、逐门分析中均有显著标签。

## 5. 遗留项

1. **T7 未做真实浏览器端到端**：缺浏览器工具与真实教务登录；计划 CRUD、加减课、设置、图表只做了构建与后端契约级验证。
2. **T11 工具可用性实测待做**：提交后由主控另派全新 subagent，通过 API/UI 构造「晚上没课」「最少早八」「最有趣课程」与强选不可选课程，并输出报告。
3. **12 节默认作息为约定值**，未逐项核对教务真实钟点；页面可编辑。
4. **周次解析**对未覆盖格式显式降级为全学期，`notes` 已标注。
5. **代码量超提案估算约 31%**，见第 2 节。
6. **「最有趣课程」无教务评分数据**，需在 T11 中明确代理指标或报告数据缺口。

## 6. T11 工具可用性实测结论

由独立 subagent 用合成课程目录、通过真实 API（TestClient + mock 解析）实测，未改仓库。

### 可达性

- **「晚上没课」**：可达，但只能手工逼近——读 `items[].time_slots` 自行筛出 9-12 节课程并逐门删除/替换，再用分析复核。没有时段筛选参数或「晚间是否占用」字段。
- **「最少早八」**：可达，同样需自行统计 `start_period <= 2` 并逐门枚举；没有早课计数或按最早节次排序/优化。
- **「最有趣课程」**：只能做弱代理（`course_category` + `enrolled/capacity` 热度代理）。教务无评分/评价/热度/标签数据，不能可靠推导「有趣」；直选式课程的概率折算还会让热度排序失真。
- **不可选与强选**：契约完整。余量 0、专业不匹配、计划内冲突默认 422；`force=true` 成功并记录 `selectable=false/forced=true/reasons`；分析中强制项概率 1.0；未知课程即使 force 仍 422。符合设计。

### 发现的问题（需修复）

1. **资格一致性缺陷（真实 bug）**：修改 `my_major` 等设置后，`GET /api/plans/{id}` 返回的已存课程项 `selectable/select_reasons` 仍是加课时的旧值；`GET /api/plans/{id}/analysis` 已按新设置更新。前端课程项徽标与分析区因此可能矛盾。修复方向：读取计划详情时按当前设置重新评估并返回，或 UI 统一以分析结果为准。
2. **`force` 不可撤销**：PATCH 只支持 `locked/required`；强制加入后无法取消 `forced`（只能删除重加），且对本来可选的课程强选也会把概率抬到 1.0。
3. **`my_grade` 惰性**：设置中保存但没有任何判定/分析使用；要么实现年级判定，要么从契约移除以免误导。
4. **专业匹配脆弱**：纯子串匹配，只写院系（如「限计算机学院」）或年级文本无法正确判断。

### 工具缺口（多为后续 AI 工具层）

- 无只读「评估/预览」端点，判断能否加入只能尝试写入。
- 无批量/原子加课、无按「无早八/晚上无课/某几天/周次/学分」筛选或排序、无优化器。
- 分析缺少逐节次占用、早/晚课计数、空闲晚间/白天等派生字段。
- `source="manual"` 允许但无写入途径；同课多课序号无「择一」语义；无计划导入/导出/差异对比。

结论：005 的模拟课表 API 在「增删改查 + 分析 + 强选」上契约完整、可操作；作为 AI/程序工具，目前只有数据与评估结果，缺少约束查询、只读预览、批量操作与优化能力，「有趣度」数据源缺失。

## 7. 审查修复（s5）

根据 T11 实测与审查结论，补充修复以下缺陷（未扩大到 AI 工具层）：

1. **资格一致性**：新增 `_with_current_eligibility(plan, client_id)`，`GET /plans/{id}` 以及 create/duplicate/add/remove/patch 等返回 Plan 的端点都按当前 `PlanSettings` 重新评估 `selectable/select_reasons`，计划详情与分析不再矛盾。
2. **强制撤销**：`PlanItemPatchRequest`/`store.patch_item` 支持 `forced`；前端强制项显示「取消强制」按钮。撤销后分析概率回到余量启发式。
3. **年级提示**：`eligibility._grade_reasons` 在 `restriction` 含年级语义时给出「未设置年级/年级限制提示」，仅软提示，不改变可选性。

测试：后端 `python -m unittest discover -s tests` → **Ran 75 tests, OK**；前端 `npm run build` 通过，`npm run lint` 0 error（既有 warning 未变）。

仍未处理（属于后续 AI 工具层，不在 005 契约范围）：约束筛选/只读预览/批量加课/优化器、逐节次占用与早晚课计数、课程评分/有趣度数据源、`manual` 课程写入、同课多课序号择一、计划导入导出与差异对比。
