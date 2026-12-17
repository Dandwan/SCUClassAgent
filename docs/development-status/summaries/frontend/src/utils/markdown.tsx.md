# frontend/src/utils/markdown.tsx

## 功能

零依赖轻量 Markdown 渲染器（任务 011 s5 新增）。只生成 React 元素，不使用 `dangerouslySetInnerHTML`，原始 HTML 会被 React 当作文本转义，不执行。

支持块级语法：`#`～`######` 标题、``` 围栏代码块、`-`/`*`/`+` 无序列表、`1.`/`1)` 有序列表、`---`/`***`/`___` 分隔线与空行分隔段落。支持行内语法：`**粗体**`、`*斜体*`、`` `行内代码` ``、`[文本](链接)`。

链接通过 `normalizeHref()` 过滤：`http(s)` 外链补 `target="_blank"` 与 `rel="noopener noreferrer"`；相对/锚点链接保留 `href`；`javascript:`、`data:` 等可执行协议只渲染为文本。不支持的复杂语法（表格、嵌套列表、引用等）按普通文本降级。

## 关系

### 被导入

- `components/IntroModal.tsx` — 渲染启动使用指南正文

## 关键词

### 组件

- `Markdown({text, className})` — 将 Markdown 字符串渲染为安全 React 元素树

### 函数

- `parseBlocks(source)` — 按行解析块级结构
- `renderInline(text, keyPrefix)` — 递归解析行内标记；每次调用使用独立正则对象，避免递归时共享 `lastIndex`
- `normalizeHref(raw)` — 协议白名单校验并标记是否外链

### 类型

- `Block` — 代码块/标题/分隔线/无序列表/有序列表/段落联合类型
- `MarkdownProps` — `{text: string, className?: string}`

## 被依赖

<!-- 无已知消费者 -->

