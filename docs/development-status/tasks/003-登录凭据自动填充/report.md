# 003 — 实现报告

## 范围

在登录页增加多账号凭据保存与自动填充：登录成功后把账号密码写入浏览器 `localStorage`，下次打开登录页自动填充最近使用账号；支持下拉切换账号、一键填充、逐条删除与清除全部。只填充、不自动提交，验证码不填充。后端、API 契约、教务代理与密码哈希流程均未改动。

## 变更的代码区域

### 新增

| 文件 | 行数 | 说明 |
|------|------|------|
| `选课工具/frontend/src/utils/credentialStore.ts` | 108 | localStorage 凭据读写；键 `scuclass.login.credentials.v1`；导出元信息列表、读取、更新、删除、清空；损坏数据与存储异常降级 |
| `docs/development-status/summaries/选课工具/frontend/src/utils/credentialStore.ts.md` | 39 | 新模块摘要（经 omd 通道） |

### 修改

| 文件 | 原始行数 | 最终行数 | 变化 |
|------|---------|---------|------|
| `选课工具/frontend/src/pages/LoginPage.tsx` | 283 | 470 | +187 / -1 |
| `docs/development-status/summaries/选课工具/frontend/src/pages/LoginPage.tsx.md` | 31 | 53 | +22 |

### 未改动

- 后端全部代码、`/api/proxy/*` 契约、密码哈希、验证码流程、其他前端页面、依赖与 tsconfig。
- `git status` 中除本任务源码、两份摘要与编排器独占的 `gates.json` / `meta.json` 外，无其他业务改动。

## 关键实现

- **React state 不含密码**：只保存 `accounts: SavedCredentialMeta[]` 与 `selectedUsername`；密码只在自动填充、一键填充和登录成功保存的瞬时局部变量中出现。
- **自动填充**：`status === 'ready'` 且 `shadowRoot` 存在后，按 `selectedUsername` 读取并填充；切换下拉框会重新填充。
- **字段定位**：用户名优先 `input[name="j_username"]`，兜底文本输入框；密码优先 `input[name="j_password"]`，兜底 `input[type="password"]`；使用原生 value setter 并派发冒泡 `input`/`change`。
- **登录成功保存**：仅在 `submitLogin` 返回 `success: true` 时，从 FormData 中提取键名含 `username` / `password` 的字段更新存储；不保存 `j_captcha`、`tokenValue`；失败、异常、兜底新窗口登录不保存。
- **排序确定性**：单测发现同一毫秒内连续写入两个账号时 `lastUsedAt` 相同、排序退化为插入顺序；已改为 `max(Date.now(), 现有最大值 + 1)` 单调递增，保证最近写入的账号始终排第一。
- **清除/删除**：删除当前账号后选中最近使用项并填充；无剩余账号或清除全部时清空表单字段；清除全部带一次 `window.confirm`。

## 测试结果

| 用例 | 操作 | 结果 |
|------|------|------|
| T1 类型与构建 | `npm run build`（`tsc -b && vite build`） | ⚠️ 失败：7 个错误全部位于**未改动的既有文件**（`CourseCard.tsx` ×3、`CoursesPage.tsx` ×3、`courseCache.ts` ×1）；`npx tsc -b --force` 过滤本任务文件为 0 错误；`npx vite build` ✅ 61 modules，346.41 kB，121ms |
| T2 Lint | `npm run lint` | ✅ 0 error；warning 均为既有项（含 `LoginPage.tsx` 基线 `startPolling` exhaustive-deps） |
| T3 存储单测 | Node 22 `--experimental-strip-types` + localStorage mock（临时脚本，已删除） | ✅ 覆盖新增、同账号更新去重、排序、trim、单删、清空、损坏 JSON、顶层非数组、非法条目过滤、读异常、写异常；首轮发现同毫秒排序问题并修复后全部通过 |
| T4 静态安全 | 检查日志、state、网络调用 | ✅ `credentialStore.ts` 仅一条不含凭据的 `console.warn`；`LoginPage.tsx` 无 console；无密码进入 `useState`；除既有 `/api/proxy/submit` 外无携带凭据的请求 |
| T5 降级路径 | 单测模拟读/写异常 | ✅ 不抛错，返回空列表或保留旧数据，不阻断登录 |
| T6 摘要同步 | `omd summary dump --sub 选课工具` | ✅ 两个摘要均可读出，内容与实现一致 |
| T7 浏览器端到端 | Playwright（chromium headless shell）+ 拦截 `/api/proxy/*` 注入假登录表单 | ✅ 13 项断言全通过：默认填充最近账号、切换账号填充、一键填充、删除后填充剩余账号、清除全部清空存储与表单、登录成功后保存新账号、未保存验证码/token |

### T7 断言明细

1. 默认自动填充最近使用账号 `20230002` 与密码。
2. 验证码保持为空。
3. 切换下拉框后填充 `20230001` / `pass1`。
4. 一键填充可恢复被手动改动的字段。
5. 删除当前账号后自动填充剩余 `20230002`。
6. 删除后 localStorage 仅剩 1 条。
7. 清除全部后 localStorage 键被移除。
8. 清除全部后表单字段被清空。
9. 清除后显示「登录成功后将自动保存」提示。
10. 登录成功后保存新账号密码。
11. 保存内容不含 `j_captcha` / `tokenValue`。

（测试脚本位于 `/tmp`，执行后已删除；预览服务已停止，`dist/` 已清理。）

## 代码量漂移

| 文件 | 提案估计 | 实际 | 偏差 |
|------|---------|------|------|
| `credentialStore.ts` | 100 ~ 130 | 108 | 区间内 |
| `LoginPage.tsx` 变化量 | +110 ~ +150 | +187 | +24.7%（< 30% 阈值） |
| `LoginPage.tsx` 最终行数 | 393 ~ 433 | 470 | +8.5% |

漂移主要来自工具栏 UI、字段 helper 与注释；逐项核对未发现提案之外的功能扩张。

## 遗留问题

1. **`npm run build` 仍失败（既有问题，非本任务引入）**：7 个 TypeScript 错误位于未改动文件，s1/s2 均复现；`npx vite build` 可正常打包。建议另开任务修复，不在本任务越界处理。
2. **真实教务端到端未验证**：缺少真实账号密码，按提案不猜测；已用 Playwright 拦截 API 的离线端到端覆盖全部交互路径。真实登录页字段结构如有变化，需人工冒烟。
3. **明文存储**：按用户确认方案使用 localStorage 明文，页面已常驻「账号密码仅保存在本机浏览器，请勿在公用设备上使用。」提示；不提供显示密码功能。
4. **兜底新窗口登录不保存**：技术上无法取得另一窗口的输入值，已在提案 §7 记录。

## 关键决定

- 保存时机为登录成功后自动更新；同一账号去重并刷新 `lastUsedAt`。
- 最近使用排序使用单调递增时间戳，避免同毫秒写入导致顺序不确定。
- 自动填充 effect 依赖 `[status, selectedUsername]`；提交 effect 依赖补充 `saveCredentialFromFields`，`startPolling` 因声明顺序保持原状（基线 warning）。
- 清除全部使用 `window.confirm` 防误触；删除单个账号不确认。

## 实施者打勾 checklist

- [x] `credentialStore.ts` 已创建，导出与存储结构符合约定
- [x] 登录页 state 只保存账号元信息，密码未进入 state
- [x] Shadow DOM 就绪后自动填充最近使用账号，切换下拉框重新填充
- [x] 一键填充、逐条删除、清除全部可用；删除/清除后表单状态正确
- [x] 仅在登录成功后 upsert，未保存验证码/token
- [x] 两个摘要经 omd 通道更新
- [x] 无后端/契约/依赖变更，无凭据日志
- [x] T1–T7 已执行并记录；T1 既有失败已如实标注
- [x] 本报告经 omd 通道写入，提交由 sub_repo 门禁触发
