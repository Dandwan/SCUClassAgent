# 选课工具/server/tests/plans.tools.test.ts

## 功能

计划工具服务层的 Vitest 用例（任务 012 s6），移植原 Python `tests/test_plan_tools.py` 的服务层部分：

- `searchCourses`：星期、节次范围、学分/余量、offset/limit 过滤与紧凑摘要字段。
- `previewAdd`：冲突、加入后指标与无冲突可选。
- 批量写操作：批量加课与重复、未登录、未知课程、不可选需 force、replace 全量替换、批量删课、替换单门、计划指标。
- `selectPreflight`：跳过已选、与课表冲突、候选间冲突保留先出现者、空计划、余量不足、未登录。
- 全部使用 `fs.mkdtemp(os.tmpdir())` 的临时 `PlanStore` 与注入的 mock 解析/课表函数，不访问真实教务。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/tools.ts` — 被测服务层。
- `选课工具/server/src/plans/store.ts` — 临时目录存储。
- `选课工具/server/src/models/schemas.ts` — 请求与计划项构造。

## 关键词

### 用例分组

- 查询 / 预览 / 批量 / 指标 / 预检 / 错误语义
