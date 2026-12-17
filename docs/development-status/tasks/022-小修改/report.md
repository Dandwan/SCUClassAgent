# 022 — README 参考 scu-plus 风格重写

## 改动

- `README.md`：参考 `The-Brotherhood-of-SCU/scu-plus` 的排版重写。
  - 居中 hero：标题、副标题、GitHub/Stars badges、导航锚点。
  - 「界面预览」用 HTML `<img>` 居中展示登录与概览截图。
  - 「功能亮点」分节：选课页面、筛选、评分与评论（含选课通免责说明）、模拟课表、每周数据、AI 选课（明确 AI 只填模拟课表）。
  - 「开源与下载」拆为「开源地址」（GitHub 仓库）与「下载地址」（GitHub Releases）；下载表格当前仅列 Linux AppImage，Windows NSIS 标注后续补充。
  - FAQ 使用 `<details>` 折叠：Bug 反馈、概率准确性、提交成功说明、AI API 来源。
  - 「开发」章节保留技术栈、目录结构、快速开始、检查/构建/打包、环境变量、运行数据、局域网与已知限制。
- `docs/development-status/summaries/README.md.md` 同步更新。

## 验证

- 9 张截图的相对路径与 `docs/assets/screenshots/` 实际文件一致。
- 免责声明与「AI 不动真实选课」保留。
- 下载地址使用 `https://github.com/Dandwan/SCUClassAgent/releases/latest`。

## 风险与说明

- Release 资产需另行上传；当前 README 仅声明 Linux AppImage 已提供、Windows 后续补充。
- GitHub 对 HTML 块内 markdown 的解析有限，标题、badges 与图片均按 scu-plus 的 HTML 写法组织。
