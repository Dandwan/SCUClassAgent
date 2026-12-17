# 022 — README 参考 scu-plus 风格重写

## §1 概述

参考 `The-Brotherhood-of-SCU/scu-plus` 的 README 排版与结构重写 `README.md`：居中标题与 badges、界面预览、emoji 功能分节、表格与 `<details>` FAQ。按用户要求把「开源与下载」拆为「开源地址」和「下载地址」，下载指向 GitHub Releases，当前只列 Linux AppImage，Windows 安装包标注后续补充。开发文档保留。

### ⚠️ 本任务的核心风险与警告

- ⚠️ GitHub 对 HTML 块内的 markdown 解析有限，图片需使用 HTML `<img>` 并保持路径正确。
- ⚠️ Release 尚未上传资产时，下载链接指向 `releases/latest`，需保证文案与实际发布状态一致（Windows 标注后续）。

## §2 触发停下报告的红线

- 若图片路径与实际文件不一致，修正后再提交。
- 不修改业务代码、配置与测试。
- 不伪造下载资产或发布状态。

## §3 文件变更指导

### 将修改的文件

- `README.md`：参考 scu-plus 风格重写。
- `docs/development-status/summaries/README.md.md`：同步摘要。

### 将创建的文件

- `docs/development-status/tasks/022-小修改/report.md`。

### 将删除的文件

- 无。

## §4 约束与注意事项

- 仅改文档；技术章节保持可用。
- 开源地址与下载地址分开；下载使用 Releases。
- Windows 安装包标注「后续补充」。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `README.md` | 约 230 | 约 ±0 | 约 230 |
| `summaries/README.md.md` | 约 40 | 约 +5 | 约 45 |
| `report.md`（新） | 0 | 约 +20 | 约 20 |

合计：约 30 行文本改动。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐项核对并停下报告。

## §6 关键质量要求

- 排版与 scu-plus 一致：居中 hero、badges、导航、功能分节、FAQ 折叠。
- 9 张截图全部引用且路径正确。
- 下载地址使用 GitHub Releases，仅列 AppImage。
- 保留「AI 不动真实选课」与评价数据免责声明。

## §7 疑问

用户已补充：开源与下载拆分、下载使用 Release、先只放 AppImage、Windows 后续补。无遗留模糊点。

## §8 测试流程

1. 检查 README 图片相对路径均存在。
2. `git status` 确认只改文档。
3. 提交后推送，核对远端 README 渲染。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | README/摘要/report 完成并推送 | 停下报告 |

## §9 提交约束

README、摘要与 report 捆绑在同一提交内。

## §10 实施者打勾 checklist

- [ ] 参考 scu-plus 排版完成
- [ ] 9 张截图路径正确
- [ ] 开源地址与 Release 下载分开
- [ ] 摘要与 report 更新
