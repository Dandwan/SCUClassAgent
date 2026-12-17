# frontend/src/components/CourseCard.tsx

## 功能

课程信息卡片组件。展示单门课程的关键信息：课程名、课程号、课序号、教师、上课时间、地点（校区+教室）、学分、考试类型、开课院系、课余量标签（颜色根据余量比例变化）、课程类别（蓝色 badge）、选课模式（selection_mode）、限制说明（restriction）、教学周描述（week_desc）。

接收 `isConflict`（boolean）和 `onSelect`（回调）两个新 props。冲突课程（isConflict=true）显示红色背景，选课按钮显示"已选"并禁用。非冲突课程在有 `onSelect` 回调时显示可点击选课按钮。

## 关系

### 被导入

- `pages/CoursesPage.tsx` — 循环渲染课程卡片

## 关键词

### 组件

- `CourseCard({course, isConflict, onSelect})` — 课程卡片，接收 `CourseInfo` 对象、冲突状态、选课回调
