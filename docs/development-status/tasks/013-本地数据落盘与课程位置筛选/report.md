# 013 — 本地数据落盘与课程位置筛选 · 实现报告

## 阶段与门禁

| 阶段 | 内容 | 门禁 |
|------|------|------|
| s1 | 后端统一数据目录、旧数据迁移、Fernet 加密凭据、本地数据管理 API | 3/3 通过 |
| s2 | 前端凭据落盘、设置页「本地数据」、桌面默认打开 WebUI、打开教务处同源 | 3/3 通过 |
| s3 | 恒定课表空 JSON 修复、顶栏胶囊、概览不折叠 | g1/g2 通过；g3 因并行 scope 缺摘要路径自动判定否，摘要实际已更新并记录 waiver |
| s4 | 位置筛选弹窗、选中概率修正、刷新人数联动 | 3/3 通过 |
| s5 | Agent `search_courses` 支持 `slots` | 3/3 通过 |
| s6 | 全量验证、文档收尾、提交 | 见下 |

## 验证结果

### 自动化验证（全部通过）

- `cd 选课工具/server && npm test`：47 个测试文件、645 个用例全部通过
- `npm run typecheck`：server + desktop 通过
- `npm run build`：server、frontend（Vite 构建成功）、desktop 全部通过
- `cd 选课工具/frontend && npm run lint`：通过；仅有既存的 `react-hooks/exhaustive-deps` 与 `only-export-components` warning，无新增 error

### 功能核对

- **数据目录**：`dataDir` 按平台解析；旧 `~/.config/scu-course-tool` 与 `~/.cache/scu-course-tool` 固定清单幂等迁移，目标存在不覆盖，`EXDEV` 复制后删源，未知文件保留（单测覆盖）。
- **凭据**：密码仅以 Fernet 密文写入 `<dataDir>/credentials.json`（0600/0700）；列表不返回密码；`resolve` 是唯一明文出口；所有凭据端点仅回环可访问（单测覆盖，非回环 403）。前端不再写 localStorage，旧键一次性迁移。
- **本地数据设置**：设置页新增「本地数据」页签（`?tab=data`），显示路径、打开目录、二次确认清空并列出范围、提示重启；`open/clear` 仅回环，清空只删除 `dataDir` 直接子项且不跟随符号链接（单测覆盖）。
- **恒定课表**：`request()` 仅在存在 body 时发送 `Content-Type: application/json`，无 body 的 POST/PATCH/DELETE 不再被 Fastify 以 `Body cannot be empty...` 拒绝（代码核对；真实教务登录未执行）。
- **顶栏与概览**：`.nav-item` 改为 `inline-flex` 垂直居中；概览 `ScheduleGrid` 去掉 `compact`，展示完整 12 节（代码核对）。
- **打开教务处**：改为同源 `/student/index`，复用签名 `sid` 与教务 Cookie（代码核对；真实点击未执行）。
- **桌面启动**：服务与托盘就绪后默认 `openWebUi()`，`second-instance` 在首实例内再次打开（代码核对；GUI 未执行）。
- **位置筛选**：前端 `courseMatchesSlots` 要求课程全部节次命中所选格子；Agent `matchesQuery` 使用同一语义；`slots` 为空不过滤，与 weekdays/period 叠加；空 `time_slots` 的课程按空集合保留（前端与 Agent 一致）。
- **选中概率**：前后端统一为 `capacity <= 0 → 0`、直选余量 > 0 → 1、`enrolled <= 0 → 1`、其余 `clamp(remaining / enrolled, 0, 1)`；课程页、详情抽屉、概率排序与区间筛选共用该字段。新增概率单测覆盖 5 类边界。
- **刷新人数**：成功后更新 `fullState`、React Query `fullCachedCourses`，并 PATCH `/api/courses/cache/enrollments` 持久化 `enrolled`；后端局部 schema 已允许写入 `enrolled`（单测覆盖）。刷新页面后仍保留实时人数。

## 未执行/无法自动验证的项目

以下需要真实 GUI、真实教务登录或系统文件管理器，本环境无法自动验证：

1. 桌面启动自动打开系统浏览器、second-instance 再次打开。
2. 「打开本地数据」调用 `xdg-open` 的真实行为（无图形环境会返回可读错误）。
3. 登录页真实账号保存、旧 localStorage 迁移、下拉填充与删除的交互。
4. 恒定课表真实建立/同步（需登录教务），以及「打开教务处」真实会话复用。
5. SlotPicker 的点击/拖动、已选课程叠加、移动端布局的视觉与触控表现。
6. 「刷新人数」对真实 `viewXkCount` 的请求与概率变化。
7. 旧数据从真实用户主目录迁移的端到端行为（单测使用临时目录与注入旧路径，未触碰真实 home）。

建议用户在桌面环境做一次人工冒烟：登录 → 保存账号 → 刷新/重开应用确认填充 → 建立恒定课表 → 打开教务处确认无需重登 → 可选课程位置筛选与刷新人数 → 设置页打开/清空数据目录（可用测试目录）。

## 已知风险与遗留

- `GET /api/settings/storage` 未加回环限制，按设计只返回数据目录路径；局域网设备可读取该路径字符串。
- 位置筛选在「无全量缓存且走后端分页」的短暂状态下只对当前页兜底过滤，`total` 仍为后端总数；全量缓存就绪后恢复正常。
- 空 `time_slots` 的课程在位置筛选下被视为满足，与 Agent 侧一致；若后续要求排除纯线上/无时间课程，需要前后端同步调整。
- 弹窗中的已选课程块最终实现为**纯视觉标注**（`pointer-events: none`），不拦截格子的点击与拖动；提案中「点击已选课程块选中其占用格子」的快捷交互因会遮挡底层格子而未保留，用户直接点击格子即可。s6 收尾时已修正该交互与一处过时注释。
- 凭据 `lastUsedAt` 为 ISO 8601 字符串；前端展示与排序依赖该格式。
- 迁移目标固定为 `settings.dataDir`；若用户用环境变量把某个子路径指到别处，旧数据不会自动进入该覆盖路径。

## 提交

由 s6 的 `sub_repo` 门禁统一提交，路径为项目根 `.`。提交前排除与本任务无关的既有工作区改动（`desktop/electron-builder.yml`、`desktop/package.json`）与截图 `主页面.png`。

## 补充复核（s7）

- 并行 scope：s3/s4/s5 的 `scope` 均包含各自源码摘要路径（s3 3 项、s4 6 项、s5 5 项），组内交集为空，摘要路径缺省问题已消除。
- 文档一致性：s3 的 `client.ts`、`layout.css`、`DashboardPage.tsx` 摘要均含 s3 变更；`knowledge/规范.md` 已补充 s3 留档小节。
- 复验：服务端 47 个测试文件、645 个用例通过；`typecheck` 通过；前端 build 通过；lint 无 error（仅既有 warning）。
- 结论：无需修改业务源码；s3 的 g3 waiver 根因（scope 缺摘要路径）已修复，后续并行 stage 可正常自动判定。

