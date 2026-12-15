"""
Pydantic 数据模型定义

为所有 API 响应提供结构化数据模型。
上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串。
"""

from __future__ import annotations

from typing import Generic, List, Optional, TypeVar
from pydantic import BaseModel, Field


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
