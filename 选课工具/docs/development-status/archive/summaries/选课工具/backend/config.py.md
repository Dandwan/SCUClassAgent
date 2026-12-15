# config.py

## 功能

配置管理模块。使用 `dataclass` 从环境变量读取所有配置项，提供合理默认值。包含教务系统基地址、学期 planCode、监听地址、CORS 域名白名单、代理超时、抓取间隔、会话过期时间、缓存 TTL 和会话密钥。

## 关系

### 被导入

- `main.py` — 读取 CORS origins、session secret
- `proxy/session.py` — 读取会话过期时间、代理超时
- `proxy/rewriter.py` — 读取白名单域名
- `proxy/forwarder.py` — 读取重定向上限、代理超时
- `scraper/courses.py` — 读取抓取间隔、缓存 TTL、planCode
- `scraper/schedule.py` — 读取缓存 TTL、planCode

## 关键词

### 类

- `Settings` — 配置数据类，包含所有配置项

### 函数

- `Settings.__init__` — 使用 `os.getenv` 读取环境变量并提供默认值
