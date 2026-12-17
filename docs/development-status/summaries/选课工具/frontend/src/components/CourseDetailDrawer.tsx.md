# frontend/src/components/CourseDetailDrawer.tsx

## 功能

共享课程详情抽屉（任务 010 s2 新增，s3 扩展只读模式）。

- 展示课程基本信息、上课时间（节次 + 钟点 + 周次）、地点、名额/概率与选课限制；底部提供「加入模拟课表」与选课按钮。
- 名额显示为「余量 / 已选人数」（任务 017）；`enrolled` 缺失或为 0 时回退显示容量，与官方选课页口径一致。
- 评价段落当前为占位「评价数据接入中」，后续评价集成阶段替换。
- `course` 接受最小结构 `DrawerCourse`：课程目录的 `CourseInfo` 与真实课表的 `ScheduleCourse` 都可直接传入；缺失的名额、概率、限制等字段按缺省处理。
- 新增可选 `readOnly`：为真实课表打开时隐藏名额/概率、选课限制与底部操作，只保留信息浏览。
- 打开时锁定页面滚动并支持 ESC 关闭；遮罩与抽屉复用 `styles/layout.css` 的 `.scrim`/`.sheet`。

## 关系

### 调用 / 引用

- `api/client.ts` — `TimeSlot` 类型
- `styles/layout.css` — `.scrim`、`.sheet`、`.sheet-head/body/foot`
- `styles/pages.css` — `.detail-*` 详情段落样式

## 关键词

### 组件

- `CourseDetailDrawer({course, open, onClose, onSelect?, onAddToPlan?, isSelected?, isConflict?, readOnly?})`

### 类型

- `DrawerCourse` — 抽屉所需最小课程字段（课程目录与真实课表均可满足）

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s12（收尾修复）

- 内嵌 `RatingDrawer` 改用 `createPortal` 挂到 `document.body`，避免被课程抽屉的 transform 影响 fixed 定位。
