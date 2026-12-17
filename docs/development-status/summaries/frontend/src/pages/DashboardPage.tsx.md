# frontend/src/pages/DashboardPage.tsx

## 功能

概览页（任务 010 s3 重做）。数据全部来自现有 `useSchedule`、`useCourses` 与 `useFullCachedCourses('free')`，不使用假数据：

- 页头：当前日期与星期、动态摘要（今日课程段数与最早开始时间、已选门数与学分）；loading 与空课表有降级文案。
- 统计卡：已选课程数、总学分、尚有余量（附带全量目录门数）、课程缓存（相对时间/未缓存与 TTL 余量）。
- 本周课表预览：`ScheduleGrid` 展示完整 12 节（任务 013 s3 去掉 `compact`，不再两节一行折叠），点击课程块打开只读 `CourseDetailDrawer`；卡片随网格纵向增高，横向溢出仍由 `grid-scroll` 滚动。
- 今日安排：按当前星期过滤真实课表，按起始节排序，展示时间段、课程、教师与教室。
- 快捷操作：跳转可选课程、模拟课表、我的课表（`useNavigate`）。
- 数据状态：缓存门数、加载时间、TTL 与「正常/未缓存」标签。
- 统计卡尺寸与 `dash-grid` 侧栏布局复用 `styles/pages.css` 的 Demo 类名。

## 关系

### 调用 / 引用

- `hooks/useCourses.ts` — `useSchedule`、`useCourses`、`useFullCachedCourses`
- `utils/courseCache.ts` — `CACHE_TTL`
- `components/ScheduleGrid.tsx` — 完整 12 节课表网格与课程块点击
- `components/CourseDetailDrawer.tsx` — 只读课程详情抽屉

## 关键词

### 组件

- `DashboardPage` — 概览页
- `StatCard({tone,label,value,unit,note,icon})` — 统计卡片子组件

## 被依赖

<!-- 无已知消费者 -->

