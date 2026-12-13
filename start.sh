#!/bin/bash
# 轻聊 启动脚本
cd "$(dirname "$0")"
if [ -n "$(ss -ltn 2>/dev/null | grep 3210)" ]; then
  echo "轻聊已在运行：http://127.0.0.1:3210"
  exit 0
fi
setsid nohup node server.js > /tmp/qingliao.log 2>&1 < /dev/null &
sleep 1
echo "轻聊已启动：http://127.0.0.1:3210"
echo "局域网地址见："
grep -E 'LAN:' /tmp/qingliao.log 2>/dev/null || true
echo "停止：pkill -f 'node server.js'   （或 kill \$(cat /tmp/qingliao.pid)）"
