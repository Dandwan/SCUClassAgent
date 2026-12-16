"""教师评价数据包（任务 010 s7）。

子模块：

- `normalize` — 课名/教师名归一化与教务院系到标准学院的映射（从
  `teacher-rating/scripts/build_profiles.py` 移植，规则保持一致）。
- `loader` — 读取 manifest 与三个 jsonl，校验 schema/行数/sha256 并建索引。
- `store` — 单例状态：启用开关持久化、zip 导入、删除与状态汇总。

本包只负责本机评价数据；不访问网络、不写入项目目录、不新增第三方依赖。
"""
