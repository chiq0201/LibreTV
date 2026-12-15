#!/bin/bash
# 停止 LibreTV（macOS）：只杀占用 18888 端口的本机服务
PORT="${PORT:-18888}"
PIDS=$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)
if [ -z "$PIDS" ]; then
  echo "没有在运行的 LibreTV（端口 ${PORT} 空闲）"
  exit 0
fi
kill $PIDS 2>/dev/null || true
sleep 1
LEFT=$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)
if [ -n "$LEFT" ]; then
  kill -9 $LEFT 2>/dev/null || true
fi
echo "已停止 LibreTV（PID: $PIDS）"
