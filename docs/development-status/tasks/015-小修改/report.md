# 015 实现报告 — 修复「打开教务处」404

## 问题

点击顶栏「打开教务处」后浏览器显示教务系统的「页面404错误」。

## 根因

- 前端 `frontend/src/components/Layout.tsx` 的 `JW_PATH` 为 `/student/index`。
- 未登录时该路径会被教务重定向到登录页（200），因此此前冒烟验证未发现问题。
- 使用真实登录会话（本机 `~/.local/share/scu-course-tool/sessions` 中的教务 Cookie）直接请求：
  - `http://zhjw.scu.edu.cn/student/index` → 404，`<title>页面404错误</title>`
  - `http://zhjw.scu.edu.cn/student/` → 404
  - `http://zhjw.scu.edu.cn/student/index.jsp` → 404
  - `http://zhjw.scu.edu.cn/student/courseSelect/selectCourse/index` → 200，`<title>选课</title>`
  - `.../freeCourse/index`、`.../planCourse/index` 同样 200。
- 结论：登录态下教务没有 `/student/index` 入口，正确的选课主页是 `/student/courseSelect/selectCourse/index`。

## 修改

- `选课工具/frontend/src/components/Layout.tsx`：`JW_PATH` 改为 `/student/courseSelect/selectCourse/index`，补充注释说明登录态 `/student/index` 为 404。
- 更新 `knowledge/规范.md` 的「打开教务处」约定。
- 更新 `summaries/选课工具/frontend/src/components/Layout.tsx.md`。

## 验证

- 真实登录态会话直接请求教务新路径返回 200「选课」页；旧路径 404 可复现。
- `cd 选课工具/frontend && npm run build`：通过。
- `npm run lint`：无新增问题（仅既有 warning）。
- 同源代理层未改动：`/student/courseSelect/selectCourse/index` 与其它非 `/api` 路径一样走透明代理，复用签名 `sid` 与教务 Cookie。

## 未决风险

- 教务系统若调整选课主页路径需再次同步；建议后续冒烟在已登录状态下执行，而不是只验证未登录重定向。
