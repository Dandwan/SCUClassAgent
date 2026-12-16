# frontend/src/components/BasicRequirementsForm.tsx

## 功能

AI 选课「基本要求」表单（任务 007 s3 新增；任务 010 s1 改用新样式类，逻辑不变）。编辑按客户端持久化的 `PlanSettings`：

- 字段：专业、年级、校区、预期学分、预计课程量、必选课程名、希望类型、规避类型、感兴趣方向、不感兴趣方向、额外注意事项。
- 从 `usePlanSettings()` 读取服务端设置填充草稿；服务端值变化且用户未编辑时同步，用户编辑中（dirty）不覆盖，避免保存后被旧缓存回写。
- 保存调用 `useUpdatePlanSettings()`：按钮显示「保存中…」，成功后显示「已保存」、失败显示错误原因。
- 保存合并（任务 007 s8）：以 `settingsQuery.data` 的最新服务端值为底，只覆盖本表单负责的 11 个基本要求字段；作息、换校区用时、睡眠/午觉/压力权重等保持服务端最新值，避免旧草稿覆盖另一面板刚保存的结果。服务端设置尚未加载时回退为保存当前草稿。
- 预设词条与后端 `config.py` 默认值一致：必选「英语/体育」、希望类型 9 项、规避类型 5 项；兴趣/不感兴趣无预设，只支持自定义。额外注意事项的默认长文由后端提供。
- 说明基本要求只作偏好与软提示，硬性可选性仅由余量与时间冲突决定。
- 任务 008：对新增字段做空值兜底，兼容旧后端响应。
- 任务 010：使用 `.form-stack`/`.form-row`/`.field`/`.form-section`/`.form-actions`/`.form-feedback` 等共享类，移除内联样式。

## 关系

### 调用 / 引用

- `hooks/usePlans.ts` — `usePlanSettings()`、`useUpdatePlanSettings()`
- `api/client.ts` — `PlanSettings` 类型
- `components/ChipEditor.tsx` — 词条编辑

### 被导入

- `components/AiSidebar.tsx` — 侧栏「基本要求」折叠区

## 关键词

### 组件

- `BasicRequirementsForm` — 无 props，内部读取并保存设置

### 常量

- `REQUIRED_PRESETS` / `PREFERRED_PRESETS` / `AVOID_PRESETS` / `INTEREST_PRESETS` / `DISINTEREST_PRESETS` — 可勾选预设词条

### 状态与函数

- `draft` / `dirty` / `feedback` — 草稿、是否编辑、保存反馈
- `update(key, value)` — 更新单个设置字段并标记 dirty
- `mergeOwnedSettings(base, draft)` — 以服务端设置为底合并本表单负责的字段
- `handleSave()` — 合并后调用设置 mutation，展示保存中/成功/失败

## 被依赖

- `components/AiSidebar.tsx`
