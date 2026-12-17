# frontend/src/pages/CoursesPage.tsx

## 功能

课程列表页，核心交互页面。集成 FilterBar 筛选栏和 CourseCard 课程卡片列表，支持分页浏览（上一页/下一页按钮 + 页码指示）。包含选课对话框（Modal，输入 tokenValue 和 inputCode），调用 `submitSelectCourse` 提交选课请求。

使用 `useFilterOptions` hook 获取筛选下拉数据（部门、课程类别），传递给 FilterBar。管理 `page`/`pageSize` 状态，`handleFilterChange` 时重置 page 为 1。

显示总数和筛选计数，加载时显示骨架屏。

任务 005 s3 构建修复：移除未使用的 `BatchSelectData` 类型导入、未调用的 `buildPageParams()` 与未使用的 `isLoading` 解构，不改变页面行为；「加入模拟课表」工具栏仍留待 s4。

## 关系

### 调用 / 引用

- `hooks/useCourses.ts` — 使用 `useCourses()`、`useSchedule()`、`useFilterOptions()`
- `components/CourseCard.tsx` — 循环渲染课程卡片
- `components/FilterBar.tsx` — 筛选栏
- `components/SlotPicker.tsx` — 按课程位置筛选弹窗（任务 013 s4）
- `api/client.ts` — 调用 `submitSelectCourse()`

## 关键词

### 组件

- `CoursesPage` — 课程列表页（含分页、选课对话框）
- `SkeletonCard` — 加载状态骨架屏

## 任务 005 追加（资格/强选）

- 新增模拟课表目标计划下拉（`usePlans`）与课程卡「＋模拟课表」加入。
- 加入遇 422「不可选」时确认后以 `force=true` 重试；结果用内联提示展示。

## 任务 018 s2（全量人数刷新与长超时）

- 「刷新人数」改为刷新当前模式**全部缓存课程**：优先 React Query `['fullCachedCourses', mode]`，无可用时回退 `fullState.courses`；每批 500 门顺序调用 `refreshEnrollmentsInBatches`。
- 每批成功后立即合并 `fullState` 与 React Query 缓存，并 `PATCH /api/courses/cache/enrollments` 持久化；按钮进行中显示「刷新中 x/y」并禁用重复点击，结束后显示成功/失败门数（失败批单独计数）。
- 单批失败不阻断后续批次；失败门数计入最终提示。
- 全量逐页获取（`fetchCourses`）显式使用 `LONG_TIMEOUT_MS`（300000ms）；抓取期间头部标签显示「同步人数中 x/y」。

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s2 / s10（重设计 + 评价）

- 新 toolbar、课程卡网格、分页、全量同步、余量刷新；课程卡/详情抽屉接入。
- 按当前页课程批量调用评价 `resolve-batch`，按 `course_code+seq_code` 缓存并传给课程卡/详情；评价停用/删除后徽标与教师入口消失。
- 保留选课、批量、抢课、验证码、目标计划、强选确认等全部原逻辑。

## 任务 013 s4（位置筛选与选中概率）

- 接入 `SlotPicker` 弹窗：页面持有 `slotPickerOpen` 与 `filter.slots`；应用后经 `handleFilterChange` 重置分页与勾选，筛选栏与工具栏显示位置筛选摘要。
- `filterAllCourses` 新增位置过滤：`courseSlotKeys` 展开每门课全部节次（裁剪到 1–12 节），`courseMatchesSlots` 要求全部命中；页面缓存/旧 API/逐页部分结果路径同样兜底过滤。
- `calcProbability` 改为「课余量 ÷ 已选人数」：容量 ≤0 → 0；直选余量 >0 → 1；已选人数 ≤0 时用 `capacity - remaining` 回退估算，回退后仍 ≤0 才返回 1；其余 clamp 0–1。任务 014 s3 起与服务端 `selectionProbability` 逐字一致，`remaining=1, capacity=50` 显示约 2% 而非 100%。
- 「刷新人数」成功后同步 `fullState`、React Query `['fullCachedCourses', mode]` 与兼容缓存接口（当前为后端缓存，`setFullCache` 为空实现），并 `PATCH /api/courses/cache/enrollments`（携带 `enrolled`）持久化；概率立即重算。
