# 选课工具/server/tests/fixtures/scraper/schedule.json

## 功能

课表 `thisSemesterCurriculum/callback` 脱敏夹具（任务 012 s5）：

- `dateList[].selectCourseList[]` 两条课程：第一条含两个 `timeAndPlaceList` 时间段、校区/教学楼/教室/周次描述，属性必修、状态置入；第二条 `timeAndPlaceList` 为空，仅 `teachingTime: 星期一[9-10节]`，验证文本兜底。
- 用于课表字段映射、缓存与 `hide_conflict` 冲突过滤断言。

## 关系

### 调用 / 引用

- `选课工具/server/tests/scraper.schedule.test.ts` — 课表解析与缓存断言。
- `选课工具/server/tests/routers.courses.test.ts` — `/schedule` 与冲突过滤 mock 响应。

## 关键词

### 内容

- 脱敏课表数据 / timeAndPlaceList / teachingTime 兜底

## 被依赖

<!-- 无已知消费者 -->

