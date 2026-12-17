# 选课工具/server/tests/plans.tools.test.ts

## 功能

计划工具服务层的 Vitest 用例（任务 012 s6，任务 011 s2 增加恒定只读守卫，任务 018 s3 增加人数刷新/同步）：

- `searchCourses`：星期、节次范围、学分/余量、offset/limit 过滤与紧凑摘要字段；任务 013 增加课程位置（`slots`）用例：完全落在格内、跨越格外、多段课程需每段都落格、空 slots 不过滤、与 weekdays/节次范围叠加。
- `previewAdd`：冲突、加入后指标与无冲突可选。
- 批量写操作：批量加课与重复、未登录、未知课程、不可选需 force、replace 全量替换、批量删课、替换单门、计划指标。
- `selectPreflight`：跳过已选、与课表冲突、候选间冲突保留先出现者、空计划、余量不足、未登录。
- 恒定只读守卫：恒定课表上的 AI 增/删/patch/替换/复制/改类型/优化均抛 `ConstantReadOnlyError`，手动来源仍可编辑；候选方案中恒定课程拒绝 AI 删除/patch/替换/整体替换；AI 加课命中恒定课表课程拒绝；AI 回滚涉及恒定课程拒绝而手动允许；优化写回保留恒定课程并给出 notes；临时清理只删临时方案。
- 人数刷新与课程同步（任务 018）：`refreshEnrollments` 刷新全部缓存课程并写回 `enrolled` 与新鲜度、`courseCodes` 只刷新匹配课程、无缓存时返回 0 并提示先同步；`enrollmentFreshness` 12 小时内为新鲜、缺失或超过 13 小时为过期；`syncCourses` 拉取课程并按需刷新，只返回计数摘要、可关闭刷新。
- 全部使用 `fs.mkdtemp(os.tmpdir())` 的临时 `PlanStore`/`CourseCache` 与注入的 mock 解析/课表/刷新函数，不访问真实教务。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/tools.ts` — 被测服务层与 `ConstantReadOnlyError`。
- `选课工具/server/src/plans/store.ts` — 临时目录存储。
- `选课工具/server/src/cache/cacheManager.ts` — 临时课程缓存与新鲜度。
- `选课工具/server/src/models/schemas.ts` — 请求与计划项构造。

## 关键词

### 用例分组

- 查询 / 预览 / 批量 / 指标 / 预检 / 错误语义 / AI 恒定只读 / 临时清理

## 被依赖

<!-- 无已知消费者 -->

