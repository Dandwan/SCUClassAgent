# 10 — 项目概况

## 产品摘要

四川大学（SCU）选课辅助工具集。现有工具链基于 Python 脚本 + Excel 中间格式，通过 Selenium 登录教务系统、requests 调用 API、openpyxl 处理 Excel 实现半自动化选课流程。

**待建新项目**：统一的 Web 选课工具，将原有分散脚本整合为带浏览器 UI 的一体化应用，提供登录、课表获取、课程筛选、一键选课等完整功能。

## 技术栈（已有工具集）

| 组件 | 技术 |
|------|------|
| 语言 | Python 3 |
| Excel 处理 | openpyxl, pandas |
| 浏览器自动化 | Selenium (Edge WebDriver) |
| HTTP 请求 | requests |
| GUI 自动化 | pyautogui, pytesseract (OCR) |

## 重要区域

- `SCUClass/选课工具/` — 统一选课 Web 工具根目录（本次迁移目标）

以下旧脚本为源仓库中的参考脚本，未随本任务迁入：

- `process.py` — 冲突检测（预制课表 vs 候选课程）
- `每日更新/t.py` — 课程筛选与格式化
- `自动课表填写/t.py` — Selenium 登录 + API 获取课表
- `自动课余量填写/t.py` — Selenium 登录 + API 获取课余量
- `自动评分/t.py` — GUI 自动化 + OCR 获取教师评分
- `排重/t.py` — 冲突检测 + 筛选折叠
- `计算选课概率/t.py` — 课余量/已选人数 概率计算
- `预处理/t.py` — 原始数据到标准格式

## 关键 API（已发现）

| API | 用途 |
|-----|------|
| `http://zhjw.scu.edu.cn/login` | 教务系统登录页 |
| `.../courseCurriculum/searchCurriculum/callback` | 查询课程信息（上课时间、校区、教室） |
| `.../selectCourse/viewXkCount/{planCode}/{courseCode}/{seqCode}` | 查询选课人数/课余量 |

## 项目不变量

- 教务系统使用 Cookie 认证，无公开 API 文档
- 所有 API 调用需要先通过 Selenium 登录获取 Cookie
- 2025-2026-2-1 为当前学期 planCode
