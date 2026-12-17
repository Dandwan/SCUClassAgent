# frontend/src/components/SlotPicker.tsx

## 功能

课程位置筛选弹窗（任务 013 s4）。7 天 × 12 节网格，显示节次起始时间；格子可点击切换，也支持 pointer 拖动连续选择/取消（pointer capture + `elementFromPoint`），触摸端禁用滚动冲突。

叠加当前真实课表（`schedule`）的已选课程块并标注「已选」；块为纯视觉标注（`pointer-events: none`），不拦截底层格子的点击与拖动。底部展示已选数量、「清除」「取消」「应用筛选」；Esc 关闭，打开时焦点进入弹窗、关闭时归还触发元素。键盘可通过 Tab 聚焦格子，Enter/Space 切换。

筛选语义由上层 `CoursesPage` 执行：课程全部上课节次都必须落在所选格子内。

## 关系

### 调用 / 引用

- `api/client.ts` — `ScheduleCourse` 类型（真实课表）。
- `components/FilterBar.tsx` — `SlotSelection` 类型。

### 被导入

- `pages/CoursesPage.tsx` — 渲染弹窗并接收应用结果。

## 关键词

### 组件

- `SlotPicker({ open, slots, schedule, onApply, onClose })`
- 内部 `SelectedBlock`、`slotKey`、`toSlots`

## 被依赖

<!-- 无已知消费者 -->

## 任务 013 s4

- 新建组件；样式 `.slot-modal`、`.slot-grid`、`.slot-cell`、`.slot-selected-block`、`.slot-foot` 等写入 `styles/pages.css`。
- 位置筛选为纯客户端过滤，不发起任何教务请求。

## 任务 013 s6（收尾修正）

- 已选课程块改为纯视觉标注（`pointer-events: none`），移除「点击课程块选中其占用格子」的交互，避免遮挡底层格子；用户直接点击格子选择/取消。
