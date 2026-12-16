/**
 * 启动使用指南弹窗（任务 011 s5）
 *
 * 每个 Node 服务进程、每个浏览器 client 由后端 `GET /api/intro/status`
 * 决定是否首次展示；确认后只关闭本地状态（后端在查询时已记录）。
 * Esc 不关闭，唯一入口是右下角「确认」，并负责焦点进入与归还。
 */

import { useEffect, useRef } from 'react'
import { Markdown } from '../utils/markdown'

const INTRO_MARKDOWN = `**本工具只提供信息检索功能，不保证信息绝对准确，请注意核实。本工具不提供任何选课建议。**

这是一个运行在本机的选课信息与模拟工具。下面几项可以帮助你快速上手。

### 登录

使用教务处账号登录后，工具会通过本机后端代理读取课程与课表信息。登录成功后账号密码会自动保存在当前浏览器本地，仅用于自动填充；**公共设备上请在使用后清除已保存账号**。

### 可选课程

在「可选课程」页可以按关键词、院系、课程类别、校区等条件筛选课程，查看实时选课人数、余量与选课概率，并与「我的课表」做时间冲突检查。工具支持批量选课与限时抢课，提交前请再次核对课程信息和验证码。

### 我的课表

「我的课表」展示从教务系统同步的已选课程与时间网格，可用于和模拟方案对比。

### 模拟课表：临时 / 候选 / 恒定

- **临时课表**：用于快速尝试的草稿，可一键清理；清理会删除全部临时方案且不可恢复。
- **候选课表**：由你维护的正式备选方案，可分析压力、课时与满课概率。
- **恒定课表**：每个浏览器最多一张，作为新方案的基线。新方案会自动带入恒定课程；恒定课程带有「恒定」标记，**AI 助手只能读取、不能新增、删除或修改**，你自己仍可正常编辑。恒定课表不会自动同步，当教务已选课程中不再包含某些恒定课程时，会询问是否只减不增地移除。

### 评价库

「评价库」汇总教师与课程的历史评价，包括评分、点名与给分分布，帮助你了解课程口碑。评价来自已导入的数据，仅供参考。

### AI 助手

右上角可以打开「AI 助手」侧栏。AI 可以基于你的基本要求分析、创建或调整模拟方案，但它**不会执行真实选课**，也没有任何提交选课的工具。最终操作请自行在教务系统中完成。

---

### 风险提示

- 选课结果以学校教务系统为准，本工具的统计与预测不构成任何保证或建议。
- 批量选课、抢课等功能会真实调用教务接口，请遵守学校规定并自行承担风险。
- 请勿在公共设备上保存账号密码；使用本工具前请确认信息来源并自行核实。
`

export interface IntroModalProps {
  onConfirm: () => void
}

export default function IntroModal({ onConfirm }: IntroModalProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    confirmRef.current?.focus()

    return () => {
      const previous = previousFocusRef.current
      if (previous && document.contains(previous)) {
        previous.focus()
      }
    }
  }, [])

  return (
    <>
      <div className="intro-scrim" aria-hidden="true" />
      <div className="intro-modal" role="dialog" aria-modal="true" aria-label="使用指南">
        <div className="intro-body">
          <Markdown text={INTRO_MARKDOWN} className="intro-markdown" />
        </div>
        <div className="intro-foot">
          <button ref={confirmRef} type="button" className="btn primary" onClick={onConfirm}>
            确认
          </button>
        </div>
      </div>
    </>
  )
}
