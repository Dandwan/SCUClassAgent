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
