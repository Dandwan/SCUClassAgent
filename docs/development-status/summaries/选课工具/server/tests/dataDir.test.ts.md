# 选课工具/server/tests/dataDir.test.ts

## 功能

`dataDir.ts` 的 Vitest 用例，全部使用系统临时目录，不触碰真实 home：

- `defaultDataDir` 平台解析：Linux 的 `XDG_DATA_HOME`/`~/.local/share`、macOS Application Support、Windows `%APPDATA%` 与缺失回退；
- 旧配置/缓存目录已知条目迁移到统一目录，未知文件保留、源条目移除；
- 重复迁移幂等无错误；
- 目标已存在时不覆盖且保留源数据；
- 注入 `rename` 抛 `EXDEV` 时复制后删除源；
- 新旧目录相同时不执行迁移。

## 关系

### 调用 / 引用

- `选课工具/server/src/dataDir.ts` — `migrateLegacyData` 与类型
- `选课工具/server/src/config.ts` — `defaultDataDir`

## 关键词

### 用例分组

- 平台默认目录解析
- 迁移 / 幂等 / 目标不覆盖 / EXDEV 回退 / 新旧目录相同

## 被依赖

<!-- 无已知消费者 -->
