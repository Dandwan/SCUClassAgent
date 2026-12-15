# frontend/src/components/CourseCard.tsx

## 功能

课程信息卡片组件。展示单门课程的关键信息：课程名、课程号、课序号、教师、上课时间、地点（校区+教室）、学分、考试类型、开课院系、课余量标签（颜色根据余量比例变化）、课程类别（蓝色 badge）、选课模式（selection_mode）、限制说明（restriction）、教学周描述（week_desc）。

接收 `isConflict`（boolean）和 `onSelect`（回调）两个新 props。冲突课程（isConflict=true）显示红色背景，选课按钮显示"已选"并禁用。非冲突课程在有 `onSelect` 回调时显示可点击选课按钮。

任务 005 s3 构建修复：`matched_fields?.includes(...)` 的结果为 `boolean | undefined`，三处高亮判断补 `?? false`，不改变渲染行为；「加入模拟课表」按钮仍留待 s4。

## 关系

### 被导入

- `pages/CoursesPage.tsx` — 循环渲染课程卡片

## 关键词

### 组件

- `CourseCard({course, isConflict, onSelect})` — 课程卡片，接收 `CourseInfo` 对象、冲突状态、选课回调

## 任务 005 追加（资格/强选）

- 新增可选 `onAddToPlan`；有回调时显示「＋模拟课表」按钮，不受满员/冲突禁用影响。

## 被依赖

<!-- 无已知消费者 -->

