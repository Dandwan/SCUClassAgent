# frontend/src/components/GrabTaskBar.tsx

## 功能

全局抢课任务栏（任务 010 s1 重做视觉，行为不变）。由 `Layout.tsx` 顶栏挂载。

- 每 3 秒轮询 `listGrabTasks`；无活跃/待验证码任务时隐藏。
- 徽标显示活跃任务数：有待验证码任务用红色，否则橙色。
- 展开面板列出待验证码与运行中/等待中的任务，显示总数、成功/失败/阻塞/待处理数量。
- 「详情」写入 `sessionStorage.grabTaskId` 并跳转 `/courses`（由课程页承接验证码入口）；「停止」调用 `stopGrab` 并在请求期间禁用按钮。
- 面板展示已完成/已停止的历史任务；点击外部关闭。

## 关系

### 调用 / 引用

- `api/client.ts` — `listGrabTasks`、`stopGrab`、`GrabStatusData`
- `react-router-dom` — `useNavigate` 跳转课程页
- `components/ErrorBoundary.tsx`（Layout 包裹） — 异常兜底

### 被导入

- `components/Layout.tsx` — 顶栏抢课状态栏

## 关键词

### 组件

- `GrabTaskBar` — 无 props

### 函数

- `statusMeta(task)` — 任务状态到中文标签与 `tag` 类
- `handleStop(taskId)` — 停止任务
- `handleOpenDetail(taskId)` — 跳转课程页查看详情/验证码

## 被依赖

- `components/Layout.tsx`
