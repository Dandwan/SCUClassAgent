# frontend/src/styles/intro.css

## 功能

启动使用指南弹窗样式（任务 011 s5 新增），复用 `index.css` / `layout.css` 的设计 token 与 `.btn` 基础。

- `.intro-scrim` / `.intro-modal`：fixed 遮罩与居中白色卡片；16px 圆角、细边框、`--shadow-3` 克制阴影、系统字体；最大宽 620px，垂直最大 88vh/820px。
- `.intro-body` / `.intro-foot`：可滚动正文与右对齐确认按钮区；正文 `overflow-y: auto`、`overscroll-behavior: contain`。不设独立标题栏，Markdown 首段免责声明即为最顶部内容。
- `.intro-markdown`：标题、段落、列表（恢复被全局 reset 的 `list-style`）、行内代码、代码块、链接、分隔线；首段（免责声明）使用 `--amber-tint` 弱提示底。
- 确认按钮使用共享 `.btn.primary`，主色 `#0b57d0`。
- 响应式：≤480px 收窄边距与圆角、确认按钮拉满；高度 ≤620px 时放宽最大高度。

## 关系

### 被导入

- `main.tsx` — 入口统一引入
- `components/IntroModal.tsx` — 使用 `.intro-*` 与 `.intro-markdown` 类

## 被依赖

<!-- 无已知消费者 -->

