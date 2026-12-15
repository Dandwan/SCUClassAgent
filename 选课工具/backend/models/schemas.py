"""
Pydantic 数据模型定义

为所有 API 响应提供结构化数据模型。
上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串。
"""

from __future__ import annotations

from typing import Generic, List, Optional, TypeVar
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
    """模拟课表设置。periods 为空时由存储层填充配置中的 12 节默认作息。"""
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
    """更新计划课程项（锁定/必选/强制）请求"""
    locked: Optional[bool] = Field(None, description="是否锁定")
    required: Optional[bool] = Field(None, description="是否必选")
    forced: Optional[bool] = Field(None, description="是否强制加入（可撤销）")
