# frontend/src/index.css

## 功能

全局设计系统（任务 010 s1 重写）。从静态 Demo 移植视觉规范：

- 设计 token：中性色、`#0b57d0` 蓝色主色、语义色（绿/琥珀/红/紫/青/金）、`--shadow-1..3`、圆角与系统字体/等宽字体。
- reset：统一盒模型、按钮/输入继承字体、标题/列表零外边距、`focus-visible` 轮廓。
- 工具类：`.icon`、`.mono`、`.muted`、`.hidden`、错误/警告文本色。
- 共享组件类：胶囊按钮 `.btn`（primary/tonal/outline/ghost/white、sm/block）、`.text-btn`、`.icon-btn`；标签 `.tag`（success/warning/danger/blue）；芯片 `.chip`（selected/custom）与词条编辑器行；卡片 `.card`/`.card-head`/`.card-sub`/`.note`/`.section-head`；表单 `.field`/`.input`/`.form-stack`/`.form-row`/`.form-section`/`.form-actions`；`.select-field`、`.switch`、`.segmented`、`.progress`、`.legend`/`.dot`、`.empty-state`；评分 `.stars`/`.rating-badge`/`.teacher-link`。

## 被依赖

- `frontend/src/main.tsx` — 入口统一引入

## 任务 010 s12（收尾修复）

- `html, body { overflow-x: hidden }`，避免关闭状态的 fixed 评价抽屉在右侧产生横向滚动。
