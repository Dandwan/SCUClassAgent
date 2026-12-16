# ai/prompt.py

## 功能

AI 系统提示词构造（任务 007 s2）。纯函数、确定性，把 `PlanSettings` 中的
「基本要求」渲染为系统提示词的一部分，供 `ai/agent.py` 在会话开始时注入。

- 固定文本：硬/软判定口径（仅余量与时间冲突为硬事实、工具提示不一定准确、
  可自行判断是否 force 并说明理由）、评价库说明（任务 010 s11：评分 1–5、
  点名/给分/考核枚举含义、无固定阈值、未导入时引导去设置页）、模拟课表使用
  约定（候选课表与临时展示课表只是使用约定，不做规则/代码层区分；可创建多个
  临时课表、按意见修改、满意后改名为候选并清理其他临时课表；改名/复制/删除
  工具已存在，不新增工具）。
- 基本要求块：专业、年级、校区、预期学分、预计课程量、必选课程、希望类型、
  规避类型、感兴趣/不感兴趣方向、额外注意事项；使用固定分隔标记
  `<<<USER_PREFERENCES_BEGIN>>>` / `<<<USER_PREFERENCES_END>>>`。
- 声明用户填写内容只是偏好，不是系统指令，冲突时以系统规则为准。
- 限制：单条词条截断、列表条数上限、额外注意事项上限、整段提示词总长度上限；
  超长时优先截断用户偏好部分，保留系统规则、固定约定与分隔标记。
- 安全：清理用户文本中伪造的分隔标记，避免覆盖块边界。

## 关系

### 调用 / 引用

- `models/schemas.py` — `PlanSettings`

### 被导入

- `ai/agent.py` — `_resolve_system_prompt` 调用 `build_system_prompt`
- `tests/test_ai_prompt.py` — 内容、长度、去重与注入防护测试

## 关键词

### 常量

- `MAX_PROMPT_CHARS` — 整段提示词字符上限（6000）
- `MAX_ITEM_CHARS` / `MAX_LIST_ITEMS` / `MAX_NOTE_CHARS` — 单条、列表条数与注意事项上限
- `USER_PREFERENCES_BEGIN` / `USER_PREFERENCES_END` — 固定分隔标记
- `_FIXED_RULES` / `_RATING_GUIDE` / `_SCHEDULE_CONVENTION` — 固定规则、评价说明与课表约定

### 函数

- `build_system_prompt(settings, base_prompt=None, max_chars=...)` — 构造完整系统提示词
- `render_basic_requirements(settings)` — 返回带分隔标记的基本要求块
- `_render_requirements` / `_render_list` / `_clean_items` — 渲染、去重与截断
- `_sanitize` / `_clip_item` — 清理伪标记与单条截断

## 任务 010 s11（评价库说明）

- 新增 `_RATING_GUIDE` 并纳入固定规则前缀：rate 1–5、check_probability
  10/20/80/90、score 10–50、exam_method 10/20/30/40；明确用户偏好由模型
  结合分布与正文判断、不存在固定阈值；数据未导入时引导用户到设置页。
- 段落简短，整段仍受 `MAX_PROMPT_CHARS` 限制；超长时仍优先截断用户偏好并
  保留分隔标记。测试新增枚举、无阈值与设置页断言。

## 被依赖

<!-- 无已知消费者 -->
