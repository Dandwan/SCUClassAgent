# frontend/src/components/ChipEditor.tsx

## 功能

受控词条编辑器（任务 007 s3 新增；任务 010 s1 改用共享样式类）。`value` 为当前选中的词条列表，`onChange` 返回新列表，组件自身不持久化。

- 预设词条渲染为可勾选按钮：点击加入/取消；取消后预设仍留在预设区，可再次勾选恢复。
- 自定义词条（不在预设中的已选项）渲染为带「×」的标签，可删除。
- 输入框支持新增自定义词条：去除首尾空白、拒绝空值与重复项，Enter 与「添加」按钮均可提交。
- `disabled` 时禁用全部交互。
- 任务 008：`value` 可能来自旧后端/旧缓存而为 `undefined`，组件先规范化为数组再使用。
- 任务 010：使用 `.chip`/`.chip-group`/`.chip-custom`/`.chip-remove`/`.chip-input-row`/`.chip-add` 类，移除内联样式。

## 关系

### 调用 / 引用

- `react` — `useState` 维护新增输入

### 被导入

- `components/BasicRequirementsForm.tsx` — 用于必选课程名、希望/规避类型、兴趣/不感兴趣方向

## 关键词

### 组件

- `ChipEditor` — props `{ presets?, value, onChange, disabled?, placeholder? }`

### 内部函数

- `togglePreset(tag)` — 勾选/取消预设词条
- `addCustom()` — 新增自定义词条（去空白、去重）
- `removeCustom(tag)` — 删除自定义词条

## 被依赖

- `components/BasicRequirementsForm.tsx`
