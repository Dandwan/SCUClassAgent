# tests/test_plan_store.py

## 功能

计划持久化测试（提案 T2）。使用临时目录隔离存储、`unittest.IsolatedAsyncioTestCase` 运行异步用例，网络调用全部 monkeypatch。覆盖：计划创建/列表/读取/重命名/复制/删除、加删课与锁定、重复课程异常、复制深拷贝、哈希文件名与原子写无临时残留、损坏 JSON 改名 `.corrupt-<ts>` 并恢复、两个 client 隔离、同 client 并发写不丢数据、默认 12 节设置、设置往返、`ensure_default_plan` 幂等与空课表/未登录不落盘。

## 关系

### 调用 / 引用

- `plans/store.py` — 被测模块
- `models/schemas.py` — 构造 `PlanItem`、`ScheduleCourse`
- `config.py` — 临时改写 `plan_store_dir`
- `unittest.mock` — patch `plans.store.fetch_user_schedule`

## 关键词

### 类

- `PlanStoreTestBase` — 临时目录与设置恢复
- `TestPlanCrud` — 计划与课程项 CRUD
- `TestPlanStorage` — 文件/原子写/损坏恢复/隔离/并发
- `TestPlanSettings` — 设置默认值与往返
- `TestEnsureDefaultPlan` — 首次预置幂等与降级

## 任务 007 s1（基本要求与预制课程）

- 默认设置断言四川大学作息（1 节 08:15-09:00、12 节 21:10-21:55）、换校区用时 30 分钟、必选课程含英语/体育、希望/规避词条与额外注意事项含候选课表/临时展示课表约定。
- 新增旧设置 JSON 兼容用例：只含旧字段时新字段取默认值；显式空字符串/空列表保持原值。
- `patch_item` 覆盖 `prefab` 开关。
- 「当前课表」预置保留全部课程，含「必修」的课程 `prefab=true`，选修课程为 false。

## 被依赖

<!-- 无已知消费者 -->

