# frontend/src/pages/SchedulePage.tsx

## 功能

我的课表页（任务 010 s3 重做），保留周视图 / 列表视图切换：

- 页头：显示已选门数与总学分，提供 `segmented` 视图切换（周视图 / 列表视图）。
- 周视图：`ScheduleGrid` 完整 7×12 网格，课程块显示课程名与教室；本地检测真实课表中的时间重叠并传入 `conflictKeys`，冲突课程红色描边；图例说明「已选课程 / 时间冲突」。
- 列表视图：按星期分组，每门课显示节次、钟点、课程名、教师、周次与地点。
- 点击网格课程块或列表项打开共享 `CourseDetailDrawer`（`readOnly`，隐藏名额、选课限制与选课操作）。
- loading、错误与空课表均使用 `.card.empty-state` 降级。

## 关系

### 调用 / 引用

- `hooks/useCourses.ts` — `useSchedule`
- `components/ScheduleGrid.tsx` — 周视图网格与课程点击
- `components/CourseDetailDrawer.tsx` — 只读课程详情

## 关键词

### 组件

- `SchedulePage` — 我的课表页，支持周视图/列表视图切换

## 被依赖

<!-- 无已知消费者 -->

