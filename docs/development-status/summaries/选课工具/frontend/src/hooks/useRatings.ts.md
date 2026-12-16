# frontend/src/hooks/useRatings.ts

## 功能

教师评价库数据 Hook（任务 010 s9 新增）。封装评价数据状态、教师/课程搜索、详情分页与批量解析的 React Query 查询。

- 查询函数统一解包后端 `{success, data, error}`，失败抛出带后端错误的异常。
- `useRatingSearch(kind, query, enabled, limit, offset)`：按 `teacher`/`course` 调用服务端搜索；`enabled=false`（数据未启用）时不发请求。
- `useRatingDetail(kind, key, offset, limit, enabled)`：教师/课程详情与评价分页；`kind` 或 `key` 为空、或数据未启用时不请求。
- `useRatingsResolveBatch(items, enabled)`：课程列表批量解析；queryKey 由 `course_code|seq_code` 集合构成，响应按课程号+课序号缓存（`staleTime` 5 分钟），供任务 010 s10 使用。
- `ratingResolveKey(courseCode, seqCode)` 生成缓存键；`indexRatingResolveResults(results)` 把批量结果整理为映射。
- 搜索与详情不保留上一 key 的占位数据，Tab/目标/分页变化时由页面显示加载态，避免教师与课程结果形状混用。

## 关系

### 调用 / 引用

- `api/client.ts` — `fetchRatingsStatus`、`searchRatingTeachers`、`searchRatingCourses`、`fetchTeacherRatingDetail`、`fetchCourseRatingDetail`、`resolveRatingsBatch` 及评价类型
- `@tanstack/react-query` — `useQuery`、`keepPreviousData`

### 被导入

- `pages/RatingsPage.tsx` — 状态、搜索与详情入口
- `components/RatingDrawer.tsx` — 详情分页查询与 `RatingKind` 类型
- 任务 010 s10 课程列表 — 批量解析

## 关键词

### 查询 Hook

- `useRatingsStatus()` — queryKey `['ratings','status']`
- `useRatingSearch(kind, query, enabled, limit=20, offset=0)` — queryKey `['ratings','search',kind,query,limit,offset]`
- `useRatingDetail(kind, key, offset=0, limit=20, enabled=true)` — queryKey `['ratings','detail',kind,key,limit,offset]`
- `useRatingsResolveBatch(items, enabled=true)` — queryKey `['ratings','resolveBatch',<course_code|seq_code 集合>]`

### 类型 / 函数

- `RatingKind` — `'teacher' | 'course'`
- `ratingResolveKey()` / `indexRatingResolveResults()`

## 被依赖

- `pages/RatingsPage.tsx`
- `components/RatingDrawer.tsx`
