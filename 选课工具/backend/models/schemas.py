"""
Pydantic 数据模型定义

为所有 API 响应提供结构化数据模型。
上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串。
"""

from __future__ import annotations

from typing import Dict, Generic, List, Optional, TypeVar
from pydantic import BaseModel, Field, field_validator


class TimeSlot(BaseModel):
    """上课时间段结构"""
    weekday: int = Field(..., ge=1, le=7, description="星期几（1=周一，7=周日）")
    start_period: int = Field(..., ge=1, le=12, description="起始节次（1-12）")
    duration: int = Field(..., ge=1, le=12, description="连续节数（1-12）")


class CourseInfo(BaseModel):
    """课程信息"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")
    name: str = Field(..., description="课程名")
    teachers: List[str] = Field(default_factory=list, description="教师列表")
    credit: float = Field(0.0, description="学分")
    exam_type: str = Field("", description="考试类型（考试/考查）")
    department: str = Field("", description="开课院系")
    department_code: str = Field("", description="开课院系代码")
    course_category: str = Field("", description="课程类别名称（如国家统一课）")
    course_category_code: str = Field("", description="课程类别代码")
    course_category2: str = Field("", description="二级课程类别名称")
    course_category2_code: str = Field("", description="二级课程类别代码")
    selection_mode: str = Field("", description="选课方式（直选式/志愿式）")
    restriction: str = Field("", description="选课限制说明")
    time_slots: List[TimeSlot] = Field(default_factory=list, description="上课时间")
    campus: str = Field("", description="校区")
    classroom: str = Field("", description="教室")
    capacity: int = Field(0, description="容量")
    enrolled: int = Field(0, description="已选人数")
    remaining: int = Field(0, description="课余量")
    week_desc: str = Field("", description="上课周次描述")
    selection_probability: float = Field(0.0, description="选中概率（0~1，基于课余量/容量）")
    matched_fields: List[str] = Field(default_factory=list, description="搜索关键词匹配到的字段列表（name/course_code/teachers），用于前端高亮标注")


class ScheduleCourse(BaseModel):
    """课表课程（与 CourseInfo 基本一致，但用于课表展示）"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field("", description="课序号")
    name: str = Field(..., description="课程名")
    teachers: List[str] = Field(default_factory=list, description="教师列表")
    credit: float = Field(0.0, description="学分")
    course_property: str = Field("", description="课程属性（必修/选修）")
    course_category: str = Field("", description="课程类别")
    status: str = Field("", description="选课状态（置入/选课）")
    time_slots: List[TimeSlot] = Field(default_factory=list, description="上课时间")
    campus: str = Field("", description="校区")
    classroom: str = Field("", description="教室")
    week_desc: str = Field("", description="上课周次描述")


class CourseFilter(BaseModel):
    """课程筛选参数"""
    keyword: Optional[str] = Field(None, description="关键词搜索（课程名/教师）")
    campus: Optional[str] = Field(None, description="校区筛选")
    teacher: Optional[str] = Field(None, description="教师筛选")
    department: Optional[str] = Field(None, description="开课院系筛选")
    course_category: Optional[str] = Field(None, description="课程类别筛选")
    mode: str = Field("free", description="选课模式（free/plan/depart/school）")
    hide_conflict: bool = Field(False, description="是否排除与已有课表冲突的课程")
    my_major: Optional[str] = Field(None, description="用户自己的专业名称，用于过滤限制专业的课程")
    page: int = Field(1, ge=1, description="分页页码")
    page_size: int = Field(50, ge=1, le=200, description="每页条数")


class GrabCourseItem(BaseModel):
    """抢课中的单门课程"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")


class StartGrabRequest(BaseModel):
    """开始抢课请求"""
    courses: List[GrabCourseItem] = Field(..., description="要抢的课程列表")
    start_time: str = Field(..., description="开始时间（ISO 格式，如 2026-07-08T12:00:00 或 now）")
    max_frequency: float = Field(..., ge=0.1, le=10.0, description="最大频率（次/秒，如 0.5 = 每 2 秒一次）")


class GrabCourseStatusItem(BaseModel):
    """单门课程的抢课状态"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")
    status: str = Field("pending", description="状态（pending/success/failed/blocked）")
    message: str = Field("", description="状态消息")
    attempts: int = Field(0, description="已尝试次数")


class StopGrabRequest(BaseModel):
    """停止抢课请求"""
    task_id: str = Field(..., description="抢课任务 ID")


class GrabCaptchaSubmitRequest(BaseModel):
    """抢课验证码提交请求"""
    task_id: str = Field(..., description="抢课任务 ID")
    input_code: str = Field(..., description="验证码")


class AddGrabCoursesRequest(BaseModel):
    """追加课程到抢课任务"""
    task_id: str = Field(..., description="抢课任务 ID")
    courses: List[GrabCourseItem] = Field(..., description="要追加的课程列表")


class CourseIdentifier(BaseModel):
    """课程标识（课程号+课序号）"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")


class RefreshEnrollmentRequest(BaseModel):
    """课余量刷新请求"""
    courses: List[CourseIdentifier] = Field(..., description="要查询实时余量的课程列表")


class EnrollmentUpdate(BaseModel):
    """单门课程的实时已选人数"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")
    enrolled: int = Field(0, description="已选人数")


class SelectCourseRequest(BaseModel):
    """选课提交请求"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")
    fajhh: str = Field("", description="方案计划号，为空时后端自动获取")
    token_value: str = Field("", description="tokenValue，为空时后端自动从教务页面获取")
    input_code: str = Field("", description="验证码（如有）")
    deal_type: str = Field("5", description="选课类型（5=自由选课）")


class BatchSelectItem(BaseModel):
    """批量选课中的单门课程"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")


class SingleSelectResult(BaseModel):
    """单门课程的选课结果"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field(..., description="课序号")
    success: bool = Field(False, description="是否成功")
    message: str = Field("", description="结果消息")
    need_captcha: bool = Field(False, description="是否需要验证码")


class BatchSelectCourseRequest(BaseModel):
    """批量选课提交请求"""
    courses: List[BatchSelectItem] = Field(..., description="要选的课程列表")
    input_code: str = Field("", description="验证码（如有，对所有课程通用）")
    deal_type: str = Field("5", description="选课类型（5=自由选课）")


class FilterOption(BaseModel):
    """筛选选项（code-name 对）"""
    code: str = Field(..., description="编号")
    name: str = Field(..., description="名称")


class FilterOptions(BaseModel):
    """筛选选项集合"""
    departments: List[FilterOption] = Field(default_factory=list, description="开课院系列表")
    categories: List[FilterOption] = Field(default_factory=list, description="课程类别列表")
    categories2: List[FilterOption] = Field(default_factory=list, description="二级课程类别列表")
    campuses: List[FilterOption] = Field(default_factory=list, description="校区列表")


T = TypeVar("T")


class PaginatedData(BaseModel, Generic[T]):
    """分页数据包装"""
    items: List[T] = Field(default_factory=list, description="当前页条目")
    total: int = Field(0, description="总条目数")
    page: int = Field(1, description="当前页码")
    page_size: int = Field(50, description="每页条数")


class ApiResponse(BaseModel, Generic[T]):
    """通用 API 响应包装"""
    success: bool = Field(True, description="是否成功")
    data: Optional[T] = Field(None, description="响应数据")
    error: Optional[str] = Field(None, description="错误信息")


# ── 模拟课表（计划）数据契约 ──────────────────────────────────
# 说明：以下模型均为任务 005 追加，不复用/不得改动既有模型。
# 模拟课表数据由 backend/plans/store.py 持久化到项目外运行目录。


class PeriodTime(BaseModel):
    """单节课的起止钟点（HH:MM）"""
    period: int = Field(..., ge=1, le=12, description="节次（1-12）")
    start: str = Field(
        ..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="开始时间 HH:MM"
    )
    end: str = Field(
        ..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="结束时间 HH:MM"
    )


class StressWeights(BaseModel):
    """可解释压力公式的权重（均为非负，可配置）"""
    per_period: float = Field(1.0, ge=0, description="每节课基础压力权重")
    early_penalty: float = Field(1.0, ge=0, description="1-2 节有课的早课惩罚权重")
    late_penalty: float = Field(1.0, ge=0, description="9-12 节有课的晚课惩罚权重")
    consecutive_penalty: float = Field(
        0.5, ge=0, description="每个连续段长度-1 的累积惩罚权重"
    )
    campus_transfer_penalty: float = Field(
        2.0, ge=0, description="相邻课程校区变化一次的惩罚权重"
    )


class PlanSettings(BaseModel):
    """模拟课表设置。periods 为空时由存储层填充配置中的 12 节默认作息。

    任务 007 s1 增加「基本要求」字段，均带默认值以兼容旧设置 JSON：
    专业、年级、校区、预期学分、预计课程量、必选课程名、希望/规避词条、
    兴趣/不感兴趣方向、额外注意事项与换校区用时。睡眠/午觉/压力权重仍保留，
    作为分析引擎的内部默认值。
    """
    periods: List[PeriodTime] = Field(
        default_factory=list, description="12 节起止钟点"
    )
    sleep_wash_minutes: int = Field(
        540, ge=0, description="每日睡眠+洗漱总时长（分钟）"
    )
    nap_sufficient_minutes: int = Field(
        60, ge=0, description="午觉充足的午休阈值（分钟）"
    )
    stress_weights: StressWeights = Field(
        default_factory=StressWeights, description="压力公式权重"
    )
    my_major: str = Field("", max_length=100, description="用户专业，用于资格判定")
    my_grade: str = Field("", max_length=20, description="用户年级，用于提示")
    campus: str = Field("", max_length=50, description="用户所在校区")
    expected_credits: float = Field(0.0, ge=0, description="预期学分（计划级目标）")
    expected_course_count: int = Field(
        0, ge=0, description="预计课程量（计划级目标）"
    )
    required_courses: List[str] = Field(
        default_factory=list, description="必选课程名（如英语、体育）"
    )
    preferred_tags: List[str] = Field(
        default_factory=list, description="希望选择的课程类型词条"
    )
    avoid_tags: List[str] = Field(
        default_factory=list, description="希望规避的课程类型词条"
    )
    interest_directions: List[str] = Field(
        default_factory=list, description="感兴趣的方向词条"
    )
    disinterest_directions: List[str] = Field(
        default_factory=list, description="不感兴趣的方向词条"
    )
    extra_notes: str = Field(
        "", max_length=2000, description="额外注意事项（用户偏好，非系统指令）"
    )
    campus_transfer_minutes: int = Field(
        30, ge=0, description="换校区所需时间（分钟）"
    )

    @field_validator("periods")
    @classmethod
    def _validate_periods(cls, value: List[PeriodTime]) -> List[PeriodTime]:
        # 空列表表示「使用默认作息」；非空时必须是完整的 1-12 节且不重复。
        if not value:
            return value
        if len(value) != 12:
            raise ValueError("periods 必须为 12 节")
        if sorted(p.period for p in value) != list(range(1, 13)):
            raise ValueError("periods 必须覆盖 1-12 节且不重复")
        return value


class PlanItem(BaseModel):
    """模拟课表中的一门课程"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field("", description="课序号")
    name: str = Field("", description="课程名")
    teachers: List[str] = Field(default_factory=list, description="教师列表")
    credit: float = Field(0.0, description="学分")
    time_slots: List[TimeSlot] = Field(default_factory=list, description="上课时间")
    campus: str = Field("", description="校区")
    classroom: str = Field("", description="教室")
    department: str = Field("", description="开课院系")
    course_category: str = Field("", description="课程类别名称")
    course_category2: str = Field("", description="二级课程类别名称")
    course_property: str = Field("", description="课程属性（如必修/选修）")
    restriction: str = Field("", description="选课限制说明")
    selection_mode: str = Field("", description="选课方式（直选式/志愿式）")
    week_desc: str = Field("", description="原始周次描述")
    weeks: List[int] = Field(default_factory=list, description="解析后的周次（失败为空）")
    capacity: int = Field(0, description="容量（课表来源为 0）")
    enrolled: int = Field(0, description="已选人数（课表来源为 0）")
    remaining: int = Field(0, description="课余量（课表来源为 0）")
    locked: bool = Field(False, description="是否锁定（分析时保持选中）")
    required: bool = Field(False, description="是否必选（分析时视为必中）")
    source: str = Field(
        "manual",
        pattern=r"^(catalog|schedule|manual)$",
        description="来源：catalog=可选课程目录，schedule=真实课表，manual=手动",
    )
    snapshot_at: str = Field("", description="快照时间（ISO 8601）")
    selectable: bool = Field(True, description="按当前设置与余量是否可选（启发式）")
    select_reasons: List[str] = Field(
        default_factory=list, description="不可选/软提示原因"
    )
    forced: bool = Field(False, description="是否强制加入（跳过资格判定）")
    prefab: bool = Field(
        False, description="是否预制课程（新建计划从课表预置时只带入预制项）"
    )


class PlanItemEligibility(BaseModel):
    """分析结果中的逐门资格与概率"""
    course_code: str = Field(..., description="课程号")
    seq_code: str = Field("", description="课序号")
    name: str = Field("", description="课程名")
    selectable: bool = Field(True, description="是否可选")
    forced: bool = Field(False, description="是否强制加入")
    reasons: List[str] = Field(default_factory=list, description="不可选/软提示原因")
    probability: float = Field(0.0, ge=0, le=1, description="分析采用的单课选中概率")


class Plan(BaseModel):
    """一张命名的模拟课表"""
    id: str = Field(..., description="计划 ID")
    name: str = Field(..., description="计划名称")
    items: List[PlanItem] = Field(default_factory=list, description="课程项")
    created_at: str = Field(..., description="创建时间（ISO 8601）")
    updated_at: str = Field(..., description="更新时间（ISO 8601）")


class PlanSummary(BaseModel):
    """计划列表项摘要"""
    id: str = Field(..., description="计划 ID")
    name: str = Field(..., description="计划名称")
    item_count: int = Field(0, description="课程项数量")
    total_credit: float = Field(0.0, description="总学分")
    updated_at: str = Field(..., description="更新时间（ISO 8601）")


class DayAnalysis(BaseModel):
    """单日分析结果（蒙特卡洛聚合）"""
    weekday: int = Field(..., ge=1, le=7, description="星期几（1-7）")
    expected_periods: float = Field(0.0, description="期望课时数")
    periods_p80: float = Field(0.0, description="课时数 P80（nearest-rank）")
    expected_stress: float = Field(0.0, description="期望压力")
    stress_p80: float = Field(0.0, description="压力 P80")
    full_day_probability: float = Field(0.0, description="1-8 节全占概率")
    lunch_window_minutes: Optional[int] = Field(
        None, description="午休窗口分钟数（上午末节→下午首节）"
    )
    dinner_window_minutes: Optional[int] = Field(
        None, description="晚餐窗口分钟数（下午末节→晚上首节）"
    )
    overnight_free_minutes: Optional[int] = Field(
        None, description="过夜自由分钟数（末节→次日首节−睡眠洗漱）"
    )
    nap_sufficient_probability: Optional[float] = Field(
        None, description="午觉充足概率（午休窗口≥阈值）"
    )


class WeekPoint(BaseModel):
    """周次折线图上的一个点"""
    week: int = Field(..., ge=1, description="周次")
    daily_avg_stress: float = Field(0.0, description="每日平均压力")
    weekly_total_stress: float = Field(0.0, description="整周总压力")
    expected_periods: float = Field(0.0, description="每日期望课时数")


class PlanSeries(BaseModel):
    """统计图的一条周序列（day × period × metric，任务 010 s4）"""
    day: str = Field(
        ...,
        pattern=r"^(all|[1-7])$",
        description="整天维度：all 或 1-7（1=周一）",
    )
    period: str = Field(
        ...,
        pattern=r"^(all|morning|afternoon|evening)$",
        description="时段：all/morning/afternoon/evening",
    )
    metric: str = Field(
        ...,
        pattern=r"^(stress|periods|full_probability)$",
        description="统计量：stress=压力指数、periods=期望节次、full_probability=满课概率",
    )
    unit: str = Field(
        "", description="单位：score/periods/probability（概率取值 0-1）"
    )
    values: List[float] = Field(
        default_factory=list,
        description="与响应 weeks 一一对齐的每周值（保留 4 位小数，无 NaN）",
    )


class PlanSeriesResponse(BaseModel):
    """计划周序列响应（任务 010 s4）"""
    plan_id: str = Field(..., description="计划 ID")
    weeks: List[int] = Field(
        default_factory=list, description="周次（升序，1..max_week）"
    )
    series: List[PlanSeries] = Field(
        default_factory=list, description="各 day × period × metric 组合的周序列"
    )


class PlanConflict(BaseModel):
    """两门课程的时间冲突"""
    course_a: str = Field(..., description="课程 A 标识（course_code/seq_code）")
    course_b: str = Field(..., description="课程 B 标识（course_code/seq_code）")
    weekday: int = Field(..., ge=1, le=7, description="冲突星期")
    overlap_periods: List[int] = Field(
        default_factory=list, description="重叠节次列表"
    )


class PlanAnalysis(BaseModel):
    """一份计划的分析结果"""
    plan_id: str = Field(..., description="计划 ID")
    generated_at: str = Field(..., description="生成时间（ISO 8601）")
    iterations: int = Field(..., ge=1, le=5000, description="蒙特卡洛迭代次数")
    days: List[DayAnalysis] = Field(default_factory=list, description="每日结果")
    weeks: List[WeekPoint] = Field(default_factory=list, description="周次折线")
    conflicts: List[PlanConflict] = Field(
        default_factory=list, description="检测到的冲突"
    )
    items: List[PlanItemEligibility] = Field(
        default_factory=list, description="逐门资格与概率"
    )
    notes: List[str] = Field(default_factory=list, description="降级/缺失说明")


class PlanCreateRequest(BaseModel):
    """新建计划请求"""
    name: str = Field(..., min_length=1, max_length=100, description="计划名称")
    from_schedule: bool = Field(False, description="是否用当前真实课表预置")

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("计划名称不能为空")
        return value


class PlanRenameRequest(BaseModel):
    """重命名计划请求"""
    name: str = Field(..., min_length=1, max_length=100, description="新名称")

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("计划名称不能为空")
        return value


class PlanItemAddRequest(BaseModel):
    """向计划添加课程请求"""
    course_code: str = Field(..., min_length=1, description="课程号")
    seq_code: str = Field("", description="课序号")
    force: bool = Field(
        False, description="强制加入：跳过资格判定（不跳过课程存在性校验）"
    )


class PlanItemPatchRequest(BaseModel):
    """更新计划课程项（锁定/必选/强制/预制）请求"""
    locked: Optional[bool] = Field(None, description="是否锁定")
    required: Optional[bool] = Field(None, description="是否必选")
    forced: Optional[bool] = Field(None, description="是否强制加入（可撤销）")
    prefab: Optional[bool] = Field(None, description="是否预制课程")


# ── 一键选课只读预检（任务 007 s4）──────────────────────────
# 预检只读：不写计划、不调用任何真实选课端点。


class SelectPreflightItem(BaseModel):
    """预检清单中的一门课程（候选/跳过/失败共用逐门原因）"""

    course_code: str = Field(..., description="课程号")
    seq_code: str = Field("", description="课序号")
    name: str = Field("", description="课程名")
    reasons: List[str] = Field(
        default_factory=list, description="该门课程在预检中的可读原因（已去重）"
    )


class SelectPreflightResult(BaseModel):
    """一键选课只读预检结果：候选、已跳过与失败三组可读清单"""

    candidates: List[SelectPreflightItem] = Field(
        default_factory=list, description="可提交的候选课程"
    )
    skipped: List[SelectPreflightItem] = Field(
        default_factory=list, description="已在当前真实课表中、按课程号跳过的课程"
    )
    failed: List[SelectPreflightItem] = Field(
        default_factory=list, description="资格不符或时间冲突的课程"
    )


# ── 通用工具层（任务 006 s1）─────────────────────────────────
# 追加课程查询、派生指标、只读预览、批量操作与通用优化器契约；
# 不改变以上既有模型的字段语义。


class CourseQuery(BaseModel):
    """可选课程查询（通用过滤，不作为任何单一场景的专用接口）"""

    keyword: Optional[str] = Field(None, description="关键词（课程名/课程号/教师）")
    mode: str = Field("free", description="选课模式（free/plan/depart/school）")
    campus: Optional[str] = Field(None, description="校区")
    department: Optional[str] = Field(None, description="开课院系")
    course_category: Optional[str] = Field(None, description="课程类别")
    teacher: Optional[str] = Field(None, description="教师")
    weekdays: List[int] = Field(
        default_factory=list, description="限定星期（1-7）；为空表示不限"
    )
    period_from: Optional[int] = Field(
        None, ge=1, le=12, description="节次范围下限（含）"
    )
    period_to: Optional[int] = Field(
        None, ge=1, le=12, description="节次范围上限（含）"
    )
    min_credit: Optional[float] = Field(None, ge=0, description="最小学分")
    max_credit: Optional[float] = Field(None, ge=0, description="最大学分")
    only_available: bool = Field(
        False, description="仅返回余量大于 0 的课程"
    )
    limit: int = Field(50, ge=1, le=200, description="返回条数上限")
    offset: int = Field(0, ge=0, description="偏移量（分页）")


class DayMetrics(BaseModel):
    """单日派生指标（按已解析周次过滤后的占用）"""

    weekday: int = Field(..., ge=1, le=7, description="星期几（1-7）")
    occupied_periods: List[int] = Field(
        default_factory=list, description="当天被占用的节次（升序）"
    )
    early_count: int = Field(0, description="早课节数（1-2 节占用数）")
    late_count: int = Field(0, description="晚课节数（9-12 节占用数）")
    earliest_period: Optional[int] = Field(None, description="当天最早节次")
    latest_period: Optional[int] = Field(None, description="当天最晚节次")
    evening_free: bool = Field(True, description="当晚 9-12 节是否无课")
    free_day: bool = Field(True, description="当天是否无课")


class PlanMetrics(BaseModel):
    """整张计划的派生指标汇总"""

    days: List[DayMetrics] = Field(
        default_factory=list, description="周一至周日的逐日指标"
    )
    evening_free_weekdays: List[int] = Field(
        default_factory=list, description="晚上无课的星期列表"
    )
    free_weekdays: List[int] = Field(
        default_factory=list, description="全天无课的星期列表"
    )
    total_early: int = Field(0, description="全周早课节数合计")
    total_late: int = Field(0, description="全周晚课节数合计")
    total_credit: float = Field(0.0, description="计划总学分")


class PlanPreviewRequest(BaseModel):
    """只读预览：把某门课程加入计划前的影响"""

    course_code: str = Field(..., min_length=1, description="课程号")
    seq_code: str = Field("", description="课序号")


class PlanPreviewResult(BaseModel):
    """只读预览结果（不会写入计划）"""

    selectable: bool = Field(True, description="按当前设置与余量是否可选")
    reasons: List[str] = Field(default_factory=list, description="不可选/软提示原因")
    conflicts: List[PlanConflict] = Field(
        default_factory=list, description="该课程与计划内课程的时间冲突"
    )
    would_add: Optional[PlanItem] = Field(None, description="将被加入的课程项快照")
    plan_metrics_after: PlanMetrics = Field(
        default_factory=PlanMetrics, description="加入后的计划指标"
    )


class PlanItemsBatchRequest(BaseModel):
    """批量加课/删课请求"""

    items: List[PlanItemAddRequest] = Field(
        default_factory=list, description="课程项列表"
    )
    replace: bool = Field(
        False, description="为 true 时用该列表替换计划内全部课程"
    )


class PlanItemReplaceRequest(BaseModel):
    """用一门课程替换计划内的另一门课程"""

    old_course_code: str = Field(..., min_length=1, description="被替换的课程号")
    old_seq_code: str = Field("", description="被替换的课序号")
    new_course_code: str = Field(..., min_length=1, description="新课程号")
    new_seq_code: str = Field("", description="新课序号")
    force: bool = Field(
        False, description="强制加入：跳过资格判定（不跳过课程存在性校验）"
    )


class OptimizeConstraints(BaseModel):
    """通用优化约束（调用方传入，不内置任何场景语义）"""

    forbidden_periods: Dict[int, List[int]] = Field(
        default_factory=dict, description="禁用时段：星期 → 禁用节次列表"
    )
    max_early: Optional[int] = Field(
        None, ge=0, description="早课节数上限（1-2 节合计）"
    )
    max_late: Optional[int] = Field(
        None, ge=0, description="晚课节数上限（9-12 节合计）"
    )
    min_credit: Optional[float] = Field(None, ge=0, description="最小学分")
    max_credit: Optional[float] = Field(None, ge=0, description="最大学分")
    preferred_categories: List[str] = Field(
        default_factory=list, description="偏好课程类别"
    )
    preferred_keywords: List[str] = Field(
        default_factory=list, description="偏好关键词（匹配课程名）"
    )
    weights: Dict[str, float] = Field(
        default_factory=dict,
        description="打分权重：category/keyword/popularity，缺省用内置默认",
    )


class OptimizeRequest(BaseModel):
    """通用优化请求"""

    candidate_limit: int = Field(
        60, ge=1, le=500, description="参与优化的候选课程上限"
    )
    constraints: OptimizeConstraints = Field(
        default_factory=OptimizeConstraints, description="硬约束与偏好"
    )
    apply: bool = Field(
        False,
        description="是否写回计划（版本化、可回滚；保留锁定/必选/强制课程）",
    )


class OptimizeResult(BaseModel):
    """通用优化结果（贪心 + 剪枝的启发式结果，不保证全局最优）"""

    candidates_considered: int = Field(0, description="参与优化的候选课程数")
    selected: List[PlanItem] = Field(
        default_factory=list, description="选中的课程组合"
    )
    metrics: PlanMetrics = Field(
        default_factory=PlanMetrics, description="选中组合的派生指标"
    )
    score: float = Field(0.0, description="选中组合的偏好得分合计")
    feasible: bool = Field(True, description="是否满足全部硬约束")
    applied: bool = Field(False, description="是否已写回计划")
    notes: List[str] = Field(default_factory=list, description="剪枝与不可行说明")


# ── 计划版本历史（任务 006 s2）────────────────────────────────
# 每次计划变更在 store 层生成一条快照；计划详情（Plan）本身不包含 history。


class PlanVersionSummary(BaseModel):
    """版本历史列表项（不含完整计划快照）"""

    version_id: str = Field(..., description="版本 ID")
    created_at: str = Field(..., description="生成时间（ISO 8601）")
    source: str = Field(
        "manual",
        pattern=r"^(manual|ai)$",
        description="来源：manual=用户操作，ai=AI 工具",
    )
    label: str = Field("", description="变更说明")
    item_count: int = Field(0, description="该版本课程项数量")
    total_credit: float = Field(0.0, description="该版本总学分")


class PlanVersionDetail(PlanVersionSummary):
    """单个版本的完整快照（恢复依据）"""

    plan: Plan = Field(..., description="变更后的计划完整快照")


# 内部存储别名：与提案中的 ``PlanVersion`` 同义。
PlanVersion = PlanVersionDetail


# ── 教师评价库（任务 010 s7）─────────────────────────────────
# 仅暴露状态与统计；不暴露原始 jsonl/zip，也不回传本机文件路径或评价正文。


class RatingsCounts(BaseModel):
    """评价数据统计"""

    teachers: int = Field(0, description="教师档案数")
    courses: int = Field(0, description="课程档案数")
    evaluations: int = Field(0, description="评价条数")


class RatingsStatus(BaseModel):
    """评价数据状态"""

    enabled: bool = Field(False, description="是否已启用（且有可用数据）")
    data_present: bool = Field(False, description="本机是否已导入评价数据")
    schema_version: Optional[int] = Field(None, description="数据 schema 版本")
    generated_at: Optional[str] = Field(None, description="数据生成时间")
    imported_at: Optional[str] = Field(None, description="本机导入时间")
    source: str = Field("", description="数据来源说明")
    counts: RatingsCounts = Field(
        default_factory=RatingsCounts, description="教师/课程/评价统计"
    )
    error: Optional[str] = Field(None, description="数据读取或校验错误")


class RatingsToggleRequest(BaseModel):
    """启用 / 停用评价数据"""

    enabled: bool = Field(..., description="是否启用评价数据")


# ── 教师评价库：搜索 / 详情 / 匹配（任务 010 s8）────────────────
# 只返回脱敏后的统计与评价正文；不暴露原始 jsonl、zip 或本机路径。


class RatingsDistributions(BaseModel):
    """评价分布统计（键为枚举值的字符串形式）"""

    rate_dist: Dict[str, int] = Field(
        default_factory=dict, description="评分分布（1.0–5.0 星）"
    )
    check_dist: Dict[str, int] = Field(
        default_factory=dict, description="点名频率分布（10/20/80/90）"
    )
    score_dist: Dict[str, int] = Field(
        default_factory=dict, description="给分档位分布（10–50）"
    )
    exam_dist: Dict[str, int] = Field(
        default_factory=dict, description="考核方式分布（10–40）"
    )


class TeacherRatingSummary(BaseModel):
    """教师评价摘要（搜索与匹配结果用）"""

    key: str = Field(..., description="教师唯一键：归一化姓名|标准学院")
    name: str = Field("", description="归一化姓名")
    college: str = Field("", description="标准学院名")
    same_name_group: str = Field("", description="同名分组（同名跨学院时相同）")
    avg_rate: Optional[float] = Field(None, description="平均评分（1–5）")
    evaluation_count: int = Field(0, description="评价条数")
    course_count: int = Field(0, description="关联课程数")
    check_dist: Dict[str, int] = Field(
        default_factory=dict, description="点名频率分布"
    )
    score_dist: Dict[str, int] = Field(
        default_factory=dict, description="给分档位分布"
    )
    exam_dist: Dict[str, int] = Field(
        default_factory=dict, description="考核方式分布"
    )


class CourseRatingSummary(BaseModel):
    """课程评价摘要（搜索与匹配结果用；不展示考勤频率）"""

    key: str = Field(..., description="课程唯一键：归一化课名")
    display_name: str = Field("", description="展示课名")
    avg_rate: Optional[float] = Field(None, description="平均评分（1–5）")
    evaluation_count: int = Field(0, description="评价条数")
    course_count: int = Field(0, description="聚合的班级数")
    teacher_count: int = Field(0, description="关联教师数")


class TeacherRatingCourse(BaseModel):
    """教师档案中的关联课程条目"""

    id: str = Field("", description="课程 id")
    name: str = Field("", description="课程原始名")
    campus: str = Field("", description="校区")
    category: Optional[int] = Field(None, description="课程类别码")
    rate: Optional[float] = Field(None, description="该课程评分")


class RatingEvaluation(BaseModel):
    """单条脱敏评价（不含评价者身份）"""

    id: str = Field(..., description="评价 id")
    course_id: str = Field("", description="课程 id")
    course_name: str = Field("", description="课程名")
    rate: Optional[float] = Field(None, description="评分（1–5）")
    check_probability: Optional[int] = Field(None, description="点名频率枚举")
    score: Optional[int] = Field(None, description="给分档位枚举")
    exam_method: Optional[int] = Field(None, description="考核方式枚举")
    description: str = Field("", description="评价正文（已脱敏）")
    created_at: Optional[str] = Field(None, description="评价时间")
    joint_course: bool = Field(False, description="是否为合上课程")


class RatingEvaluationPage(BaseModel):
    """评价明细分页"""

    items: List[RatingEvaluation] = Field(
        default_factory=list, description="当前页评价"
    )
    total: int = Field(0, description="评价总数")
    limit: int = Field(20, description="每页条数")
    offset: int = Field(0, description="偏移量")


class TeacherRatingDetail(BaseModel):
    """教师档案详情 + 分页评价"""

    key: str = Field(..., description="教师唯一键")
    name: str = Field("", description="归一化姓名")
    college: str = Field("", description="标准学院名")
    same_name_group: str = Field("", description="同名分组")
    aliases: List[str] = Field(default_factory=list, description="原始姓名别名")
    avg_rate: Optional[float] = Field(None, description="平均评分")
    evaluation_count: int = Field(0, description="评价条数")
    course_count: int = Field(0, description="关联课程数")
    stats: RatingsDistributions = Field(
        default_factory=RatingsDistributions, description="分布统计"
    )
    courses: List[TeacherRatingCourse] = Field(
        default_factory=list, description="关联课程"
    )
    evaluations: RatingEvaluationPage = Field(
        default_factory=RatingEvaluationPage, description="评价分页"
    )


class CourseRatingTeacher(BaseModel):
    """课程档案中的关联教师条目"""

    key: str = Field("", description="教师唯一键")
    name: str = Field("", description="归一化姓名")
    college: str = Field("", description="标准学院名")


class CourseRatingDetail(BaseModel):
    """课程档案详情 + 分页评价（不展示考勤频率）"""

    key: str = Field(..., description="课程唯一键")
    display_name: str = Field("", description="展示课名")
    base_name: str = Field("", description="基础课名")
    course_count: int = Field(0, description="聚合的班级数")
    teacher_count: int = Field(0, description="关联教师数")
    teachers: List[CourseRatingTeacher] = Field(
        default_factory=list, description="关联教师"
    )
    campuses: List[str] = Field(default_factory=list, description="开课校区")
    categories: List[int] = Field(default_factory=list, description="课程类别码")
    avg_rate: Optional[float] = Field(None, description="平均评分")
    evaluation_count: int = Field(0, description="评价条数")
    stats: RatingsDistributions = Field(
        default_factory=RatingsDistributions, description="分布统计"
    )
    evaluations: RatingEvaluationPage = Field(
        default_factory=RatingEvaluationPage, description="评价分页"
    )


class RatingsTeacherSearchResult(BaseModel):
    """教师搜索结果"""

    items: List[TeacherRatingSummary] = Field(default_factory=list)
    total: int = Field(0, description="命中总数")
    limit: int = Field(20, description="每页条数")
    offset: int = Field(0, description="偏移量")


class RatingsCourseSearchResult(BaseModel):
    """课程搜索结果"""

    items: List[CourseRatingSummary] = Field(default_factory=list)
    total: int = Field(0, description="命中总数")
    limit: int = Field(20, description="每页条数")
    offset: int = Field(0, description="偏移量")


class RatingsResolveRequest(BaseModel):
    """单条课程 -> 评价档案匹配请求"""

    course_name: str = Field("", description="选课课程名")
    teacher: str = Field("", description="教务教师原始串（可含 *、多人与「等」）")
    department: str = Field("", description="教务开课院系简称")


class RatingsMatchInfo(BaseModel):
    """匹配方法"""

    teacher_method: Optional[str] = Field(
        None, description="教师匹配方法：exact/name；未匹配为 null"
    )
    course_method: Optional[str] = Field(
        None,
        description="课程匹配方法：exact/strip/teacher-exact/"
        "teacher-contain/fuzzy；未匹配为 null",
    )


class RatingsResolved(BaseModel):
    """单条匹配结果（不含评价明细）"""

    matched: bool = Field(False, description="是否至少匹配到教师或课程")
    teacher: Optional[TeacherRatingSummary] = Field(None, description="教师摘要")
    course: Optional[CourseRatingSummary] = Field(None, description="课程摘要")
    match: RatingsMatchInfo = Field(
        default_factory=RatingsMatchInfo, description="匹配方法"
    )


class RatingsResolveBatchItem(BaseModel):
    """批量匹配的单条输入"""

    course_code: str = Field("", description="课程号（回显用）")
    seq_code: str = Field("", description="课序号（回显用）")
    course_name: str = Field("", description="选课课程名")
    teacher: str = Field("", description="教务教师原始串")
    department: str = Field("", description="教务开课院系简称")


class RatingsResolveBatchRequest(BaseModel):
    """批量匹配请求（供课程列表页一次解析当前页）"""

    items: List[RatingsResolveBatchItem] = Field(
        default_factory=list, description="待匹配课程"
    )


class RatingsResolveBatchItemResult(RatingsResolved):
    """批量匹配的单条结果，回显课程号与课序号"""

    course_code: str = Field("", description="课程号")
    seq_code: str = Field("", description="课序号")


class RatingsResolveBatchResult(BaseModel):
    """批量匹配结果"""

    items: List[RatingsResolveBatchItemResult] = Field(
        default_factory=list, description="逐条匹配结果"
    )
