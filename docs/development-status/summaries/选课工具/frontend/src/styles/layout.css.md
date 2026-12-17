# frontend/src/styles/layout.css

## 功能

布局壳样式（任务 010 s1 新增），从 Demo 拆分移植：

- 页面骨架：`.app-shell` 横向 flex 容器、`.app` 内容列、`.main`（最大 1320px、居中）与 `.page`/`.page-head`/`.overline`/`.lede`/`.head-actions`。
- 顶栏：`.topbar`（sticky、半透明模糊）、品牌与 logo、胶囊导航 `.nav-item.active`、右侧操作区；窄屏隐藏品牌名/链接文案。
- 抢课状态栏：`.grab` 徽标、`.grab-panel` 下拉、任务卡与历史记录、验证码/运行状态色。
- 遮罩/抽屉/弹窗基础：`.scrim`、`.sheet*`、`.modal*` 与 Toast。
- AI 挤压布局：桌面端（>900px）`.ai-drawer` 为 420px sticky flex 列，参与挤压页面；≤900px 改为固定覆盖并显示 `.ai-scrim`。
- 响应式断点：1200/960/760px 的顶栏与页面容器调整。

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s12（收尾修复）

- `.page` 的 `fade-up` 动画改为只动 opacity，避免 transform 祖先把 fixed 抽屉变成相对页面定位（评价抽屉/课程详情错位）。
- 桌面端 `body.ai-open .sheet { right: 420px }`，fixed 抽屉不盖住 AI 侧栏。

## 任务 013 s3（顶栏胶囊居中）

- `.nav-item` 增加 `display: inline-flex; align-items: center; justify-content: center;`，在固定 36px 高度内让文字垂直居中；移动端断点（≤760px）只调整 padding/font-size，高度与居中保持一致。
