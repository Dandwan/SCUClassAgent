#!/usr/bin/env bash
# SCU 选课工具 — 一键启动脚本
# 用法: ./start.sh

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"
CONDA_ENV="scu_class"
BACKEND_PORT=${BACKEND_PORT:-8000}
FRONTEND_PORT=${FRONTEND_PORT:-3456}

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'
BOLD='\033[1m'

cleanup() {
    echo ""
    echo -e "${YELLOW}正在关闭服务...${NC}"
    [ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null && echo -e "  ${GREEN}✓${NC} 后端已停止"
    [ -n "$FRONTEND_PID" ] && kill "$FRONTEND_PID" 2>/dev/null && echo -e "  ${GREEN}✓${NC} 前端已停止"
    exit 0
}
trap cleanup SIGINT SIGTERM

# ---------- conda 环境 ----------
echo -e "${YELLOW}[1/4] 激活 conda 环境 ${CONDA_ENV}...${NC}"
eval "$(conda shell.bash hook)"
conda activate "$CONDA_ENV" 2>/dev/null || {
    echo -e "  ${RED}✗${NC} 环境 $CONDA_ENV 不存在，尝试创建..."
    conda create -y -n "$CONDA_ENV" python=3.12
    conda activate "$CONDA_ENV"
}
echo -e "  ${GREEN}✓${NC} Python: $(which python) ($(python --version 2>&1))"

# ---------- 检查后端依赖 ----------
echo -e "${YELLOW}[2/4] 检查后端依赖...${NC}"
cd "$BACKEND_DIR"
if python -c "from main import app" 2>/dev/null; then
    echo -e "  ${GREEN}✓${NC} 依赖已安装，跳过安装"
else
    pip install -r requirements.txt -q 2>&1 | tail -2
    echo -e "  ${GREEN}✓${NC} 依赖安装完成"
fi

# ---------- 释放端口 ----------
for PORT in $BACKEND_PORT $FRONTEND_PORT; do
    if lsof -ti :"$PORT" &>/dev/null; then
        OLD_PIDS=$(lsof -ti :"$PORT")
        echo -e "  ${YELLOW}⚠${NC} 端口 $PORT 被占用，正在释放 (PID: $OLD_PIDS)..."
        kill $OLD_PIDS 2>/dev/null
        sleep 1
    fi
done

# ---------- 启动后端 ----------
echo -e "${YELLOW}[3/4] 启动后端服务 (uvicorn :$BACKEND_PORT)...${NC}"
cd "$BACKEND_DIR"
python -m uvicorn main:app --host 0.0.0.0 --port "$BACKEND_PORT" &
BACKEND_PID=$!

# 等待后端真正就绪
for i in $(seq 1 10); do
    if curl -sf "http://localhost:$BACKEND_PORT/api/health" &>/dev/null; then
        echo -e "  ${GREEN}✓${NC} 后端启动成功 PID: $BACKEND_PORT → PID: $BACKEND_PID"
        break
    fi
    if [ "$i" -eq 10 ]; then
        echo -e "  ${RED}✗${NC} 后端启动失败，请检查错误日志"
        exit 1
    fi
    sleep 1
done

# ---------- 启动前端 ----------
echo -e "${YELLOW}[4/4] 启动前端服务 (Vite :$FRONTEND_PORT)...${NC}"
cd "$FRONTEND_DIR"
npm run dev -- --host 0.0.0.0 --port "$FRONTEND_PORT" &
FRONTEND_PID=$!

# 等待前端就绪
ACTUAL_PORT=""
for i in $(seq 1 15); do
    if lsof -p "$FRONTEND_PID" -i 2>/dev/null | grep -q LISTEN; then
        ACTUAL_PORT=$(lsof -p "$FRONTEND_PID" -i -P -n 2>/dev/null | grep LISTEN | head -1 | sed 's/.*://' | sed 's/ .*//')
        break
    fi
    sleep 1
done

echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}  ${BOLD}SCU 选课工具已启动！${NC}"
echo -e "${GREEN}  前端地址: http://localhost:${ACTUAL_PORT:-$FRONTEND_PORT}${NC}"
echo -e "${GREEN}  后端地址: http://localhost:$BACKEND_PORT${NC}"
echo -e "${GREEN}  按 Ctrl+C 停止所有服务${NC}"
echo -e "${GREEN}========================================${NC}"

# 等待任意子进程退出
wait
