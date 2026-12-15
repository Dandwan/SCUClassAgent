#!/usr/bin/env bash
# ============================================================
# assemble-handoff-context.sh
# 将 docs/development-status/ 下所有固定必读的状态文件
# 按顺序拼接为单一输出，节约 agent 逐文件读取的 token 消耗。
#
# 用法:
#   ./assemble-handoff-context.sh              # 路线 1/2 通用：拼接所有状态文件
#   ./assemble-handoff-context.sh --task 001   # 路线 2：额外拼接 tasks/001-*/proposal.md
#   ./assemble-handoff-context.sh --route1     # 路线 1：拼接到 proposal.md 模板（不含 task）
#   ./assemble-handoff-context.sh --help
#
# 输出到 stdout，可直接管道：
#   ./assemble-handoff-context.sh | pbcopy          # macOS 剪贴板
#   ./assemble-handoff-context.sh --task 001 > /tmp/ctx.md
# ============================================================

set -euo pipefail

# --- 参数解析 --------------------------------------------------
TASK_NUM=""
MODE="full"   # full | route1

usage() {
    cat <<'EOF'
用法:
  assemble-handoff-context.sh [选项]

  不带选项       拼接所有固定必读文件（00-index, 10-overview, 20-*, 30-*, handoff-updates/*）
  --task NNN     额外拼接 tasks/NNN-*/proposal.md（路线 2 场景）
  --route1       路线 1 专属模式：拼接固定文件 + 方案打磨检查清单
  --help         显示此帮助

输出到 stdout。
EOF
    exit 0
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --task)
            TASK_NUM="$2"
            shift 2
            ;;
        --route1)
            MODE="route1"
            shift
            ;;
        --help)
            usage
            ;;
        *)
            echo "未知参数: $1" >&2
            usage
            ;;
    esac
done

# --- 项目根目录探测 --------------------------------------------
detect_project_root() {
    # 优先 git root，否则用脚本所在目录的父目录
    if git rev-parse --show-toplevel >/dev/null 2>&1; then
        git rev-parse --show-toplevel
    else
        cd "$(dirname "$0")" && pwd
    fi
}

PROJECT_ROOT=$(detect_project_root)

# --- 状态目录探测 ----------------------------------------------
detect_status_dir() {
    local candidates=(
        "$PROJECT_ROOT/docs/development-status"
        "$PROJECT_ROOT/.claude/development-status"
    )
    for d in "${candidates[@]}"; do
        if [[ -d "$d" ]]; then
            echo "$d"
            return
        fi
    done
    # fallback: 如果有 docs/ 但没有 development-status/，返回默认路径
    echo "$PROJECT_ROOT/docs/development-status"
}

STATUS_DIR=$(detect_status_dir)

# --- 输出头部 --------------------------------------------------
output_header() {
    echo "# Handoff 上下文整合 — $(date '+%Y-%m-%d %H:%M:%S')"
    echo ""
    echo "**项目**：$PROJECT_ROOT"
    echo "**状态目录**：$STATUS_DIR"
    echo "**模式**：$MODE"
    [[ -n "$TASK_NUM" ]] && echo "**任务编号**：$TASK_NUM"
    echo ""
    echo "---"
    echo ""
}

# --- 安全读取文件 ----------------------------------------------
safe_cat() {
    local file="$1"
    local label="$2"
    if [[ -f "$file" ]]; then
        echo ""
        echo "<!-- BEGIN: $label -->"
        echo ""
        cat "$file"
        echo ""
        echo "<!-- END: $label -->"
        echo ""
    else
        echo ""
        echo "<!-- NOT FOUND: $label ($file) -->"
        echo ""
    fi
}

# --- 按编号排序的 handoff-updates ------------------------------
read_handoff_updates() {
    local dir="$STATUS_DIR/handoff-updates"
    if [[ ! -d "$dir" ]]; then
        echo ""
        echo "<!-- NOT FOUND: handoff-updates/ 目录不存在 -->"
        echo ""
        return
    fi

    local files
    files=$(find "$dir" -maxdepth 1 -name '[0-9][0-9][0-9]*.md' -type f | sort)
    if [[ -z "$files" ]]; then
        echo ""
        echo "<!-- handoff-updates/ 目录为空 -->"
        echo ""
        return
    fi

    for f in $files; do
        local num
        # 从文件名提取前导数字 (001, 002, ...)，不依赖 grep -P
        num=$(basename "$f" | sed -n 's/^\([0-9]\{1,\}\).*/\1/p')
        safe_cat "$f" "handoff-update #$num — $(basename "$f")"
    done
}

# --- 按编号排序的架构/状态文档 --------------------------------
read_numbered_section() {
    local pattern="$1"
    local section_name="$2"
    local files
    files=$(find "$STATUS_DIR" -maxdepth 1 -name "$pattern" -type f 2>/dev/null | sort)
    if [[ -z "$files" ]]; then
        echo ""
        echo "<!-- 无 $section_name 文件 -->"
        echo ""
        return
    fi
    for f in $files; do
        safe_cat "$f" "$(basename "$f")"
    done
}

# --- 读取任务提案 ----------------------------------------------
read_task_proposal() {
    local num="$1"
    local task_dir
    task_dir=$(find "$STATUS_DIR/tasks" -maxdepth 1 -type d -name "${num}-*" 2>/dev/null | head -1)
    if [[ -z "$task_dir" ]]; then
        echo ""
        echo "<!-- NOT FOUND: tasks/${num}-*/ 目录不存在 -->"
        echo ""
        return
    fi
    safe_cat "$task_dir/proposal.md" "任务 $num — proposal.md"
}

# --- 读取方案打磨检查清单（路线 1 专属）------------------------
read_route1_checklist() {
    echo ""
    echo "<!-- BEGIN: Route 1 方案打磨检查清单（来自 skill references） -->"
    echo ""
    cat <<'CHECKLIST'
# 方案打磨关卡 — 8 类自我审视清单

## A. 完整性与丰满度
- 这个方案是完整的工程交付，还是仅一个最小补丁/空壳框架？
- 每个文件的变更方向是否明确？是否有遗漏的文件？
- 按此指导实现后，功能是否直接可用、完善，而非需要后续大量补充的半成品？
- 是否至少考虑过一个替代方案并能够论证当前选择的优势？

## B. 模块化与架构
- 每个模块的职责是否单一清晰？文件是否超过 300 行阈值？
- 是否与项目现有架构模式一致？如不一致，是否有充分理由？
- 组件间是否低耦合高内聚？依赖关系是否清晰可控？
- 是否有为未来合理扩展预留接口，而非写死假设？

## C. 性能（Performance）— 生产级硬指标
- 关键路径的吞吐量和延迟目标是什么？方案是否能满足？
- 是否存在不必要的重复计算、重复 I/O、重复网络请求？是否考虑缓存策略？
- 数据库查询是否有索引覆盖？是否存在 N+1 查询问题？是否考虑连接池管理？
- 内存使用是否可控？是否存在大对象常驻、内存泄漏风险？
- 启动时间和首次响应时间是否在可接受范围内？
- 如涉及网络调用，是否考虑超时、重试、退避策略？
- 是否考虑了资源限制（CPU、内存、文件描述符、连接数）和相应的保护机制？

## D. 并发性与线程安全（Concurrency）— 生产级硬指标
- 是否存在共享可变状态？对共享状态的访问是否线程安全？
- 并发请求处理模型是什么（线程池/协程/事件循环/actor model）？选型是否合理？
- 是否存在竞态条件（race condition）、死锁（deadlock）、活锁（livelock）风险？
- 锁的粒度和持有时间是否合理？是否存在锁争用热点？
- 异步操作的生命周期是否受控（取消、超时、清理）？
- 如涉及消息队列/事件总线，是否考虑消息顺序、幂等、重复消费？
- 连接池/对象池的并发访问是否安全？大小配置是否合理？

## E. 安全性（Security）— 生产级硬指标
- 所有外部输入是否有校验、净化和类型约束？是否防御注入攻击（SQL/命令/模板注入）？
- 认证（Authentication）和授权（Authorization）机制是否完整？是否存在权限绕过路径？
- 敏感数据（密钥、令牌、密码、PII）是否加密存储和传输？是否可能泄露到日志/错误消息中？
- 是否遵循最小权限原则（least privilege）？默认配置是否安全？
- 是否存在 CSRF、XSS、SSRF、路径遍历等常见漏洞面？
- 第三方依赖是否有已知漏洞？版本是否及时更新？
- 速率限制（rate limiting）和 abuse prevention 是否考虑？

## F. 错误处理与韧性
- 错误路径是否都有明确处理策略？哪些大声失败，哪些静默处理？
- 外部依赖不可用时，系统如何降级（graceful degradation）？是否有熔断（circuit breaker）？
- 是否有合理的重试策略？重试是否幂等？
- 日志级别是否合理？关键路径是否有足够的可观测性埋点（metrics/tracing/logging）？

## G. API/数据契约完整性
- API/数据契约是否定义完整（输入、输出、错误码、序列化格式）？
- 破坏性变更是否有迁移方案？版本管理策略是否明确？
- 数据模型是否考虑了演进（schema migration、向前兼容）？

## H. 测试完整性
- 是否设计了脱离项目的独立测试流程（测试数据、脚本、产物均不在项目目录内）？
- 测试是否覆盖所有功能路径：正常路径、异常/错误路径、边界条件、并发场景？
- 测试流程是否包含回归检查，确保未破坏现有功能？
- 每个测试用例是否足够详细（场景、前置条件、操作步骤、预期结果、清理步骤），使后续实现者无需猜测即可执行？
- 测试环境要求是否明确？是否需要特殊的工具、依赖或外部服务？
- 测试是否有明确的通过/失败判定标准？
CHECKLIST
    echo ""
    echo "<!-- END: Route 1 方案打磨检查清单 -->"
    echo ""
}

# --- 主流程 ----------------------------------------------------
main() {
    output_header

    # 1. 00-index.md — 入口索引
    safe_cat "$STATUS_DIR/00-index.md" "00-index.md"

    # 2. 10-project-overview.md — 项目概述
    safe_cat "$STATUS_DIR/10-project-overview.md" "10-project-overview.md"

    # 3. handoff-updates/* — 历史交接记录（按编号排序）
    read_handoff_updates

    # 4. 20-*.md — 架构文档（按编号排序）
    read_numbered_section "20-*.md" "架构文档"

    # 5. 30-*.md — 当前状态文档（按编号排序）
    read_numbered_section "30-*.md" "当前状态文档"

    # 6. 路线 1 专属：方案打磨检查清单
    if [[ "$MODE" == "route1" ]]; then
        read_route1_checklist
    fi

    # 7. 路线 2 专属：任务提案
    if [[ -n "$TASK_NUM" ]]; then
        read_task_proposal "$TASK_NUM"
    fi
}

main "$@"
