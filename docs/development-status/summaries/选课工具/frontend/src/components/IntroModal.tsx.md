# frontend/src/components/IntroModal.tsx

## 功能

启动使用指南弹窗（任务 011 s5 新增）。正文由 `utils/markdown.tsx` 渲染，第一段即加粗免责声明「本工具只提供信息检索功能，不保证信息绝对准确，请注意核实。本工具不提供任何选课建议。」，是弹窗内容最顶部；不设独立标题栏，Markdown 中也不重复欢迎标题。教程覆盖登录、可选课程、我的课表、模拟课表的临时/候选/恒定、评价库、AI 助手与风险提示。

交互与可访问性：

- `role="dialog"`、`aria-modal="true"`、`aria-label="使用指南"`。
- 打开时记录当前焦点并把焦点移到右下角唯一「确认」按钮。
- 确认只触发 `onConfirm()` 关闭本地状态；后端在查询状态时已记录本次展示。
- 卸载时把焦点归还打开前元素；不监听 Esc，必须点击「确认」。
- 正文区域 `max-height` + `overflow-y: auto`，移动端可滚动。

## 关系

### 调用 / 引用

- `utils/markdown.tsx` — `Markdown` 组件
- `styles/intro.css` — `.intro-scrim`、`.intro-modal`、`.intro-body/foot`、`.intro-markdown`

### 被导入

- `App.tsx` — `intro.show` 为真时挂载，`onConfirm={intro.dismiss}`

## 关键词

### 组件

- `IntroModal({onConfirm})` — 启动指南弹窗
- 内部常量 `INTRO_MARKDOWN` — 中文教程与免责声明正文

### 类型

- `IntroModalProps` — `{onConfirm: () => void}`

## 被依赖

<!-- 无已知消费者 -->

