# ratings/__init__.py

## 功能

教师评价数据包入口（任务 010 s7）。仅包含包说明，不导入子模块，避免导入副作用。
子模块：

- `normalize` — 课名/教师名归一化与学院映射（从 `teacher-rating/scripts/build_profiles.py` 移植）。
- `loader` — manifest 与三个 jsonl 的读取、校验与索引。
- `store` — 单例状态、启用开关持久化、zip 导入与删除。

本包只处理本机评价数据，不访问网络、不写入项目目录、不新增第三方依赖。

## 关系

### 被导入

- `ratings/loader.py`、`ratings/store.py`、`routers/ratings.py` 作为包入口被 Python 自动加载。

## 关键词

### 常量

- 无

### 函数

- 无

## 被依赖

<!-- 无已知消费者 -->
