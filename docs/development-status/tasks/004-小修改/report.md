# 004 — 实现报告

## 问题

即使账号密码正确，登录仍提示「登录失败，请检查用户名和密码」。

## 根因

`backend/routers/proxy.py` 的 `_hash_jw_password` 仍按旧版教务前端公式计算密码哈希，
没有使用登录表单的 `tokenValue`。当前教务 `login.js` 的 `encodePass()` 为：

```js
pass = hex_md5(hex_md5(pwd, 'v6'), token) + '*' + hex_md5(hex_md5(pwd, ''), token)
```

其中 `md5.min.js` 的 `hex_md5(s, ver)` 会在 `s` 末尾追加
`"{" + (ver === 'v6' ? 'Urp602019' : ver) + "}"`。旧实现缺少外层 `{token}`，
因此任何密码提交后哈希都与服务端期望不一致。

运行日志可直接佐证：

```
[login] fields=['lang','tokenValue','j_username','j_password','j_captcha']
POST /j_spring_security_check → 302 → /login?errorCode=badCredentials
[login] FAILED url=.../login?errorCode=badCredentials
```

## 变更

### `选课工具/backend/routers/proxy.py`

- 新增 `_md5_with_ver(text, ver)`，精确模拟教务 `hex_md5(string, ver)` 的后缀规则。
- `_hash_jw_password(raw_password, token)` 改为按 `encodePass()` 计算：
  `part1 = md5_with_ver(md5_with_ver(pwd, 'v6'), token)`，
  `part2 = md5_with_ver(md5_with_ver(pwd, ''), token)`，返回 `part1*part2`。
- `proxy_submit` 从提交字段读取 `tokenValue` 并传入哈希函数；日志仅记录 token 是否存在。
- 缺少 token 时按空 `ver` 处理，退化为旧的双 MD5 结果，不抛错。

`scripts/watch_ds.py` 走同一 `/api/proxy/submit`，随之修复，无需改动脚本。

## 验证

| 用例 | 结果 |
|------|------|
| Python 实现与教务 `login.js` 公式对比（node 计算同输入） | ✅ 输出完全一致 |
| `python3 -m py_compile routers/proxy.py` | ✅ 通过 |
| 真实账号登录 | ⏳ 需用户重启后端后重试（本地无凭据） |

对比样例（pwd=`Test@123456`, token=`abc123token`）：

```
JS / 修复后: e0dd32b825f2ae00c86c4cd425296374*9360712983d3edd222667ab8e1ffd79a
修复前:      0ba1a75c7917604aa803b8284e99f297*69b486559229738facdfa7536fba1b95
```

## 范围说明

单文件、约 15 行、无 API 契约/架构变更。前端与脚本无需改动。
