#!/bin/sh
# 容器启动：初始化 /data，拉起后端与 nginx，转发信号并回收子进程
# 不使用 wait -n（NAS 休眠/备份场景会异常退出 147）

mkdir -p /data/save

# 幂等初始化：仅补齐缺失文件，不覆盖已有用户数据
for f in games.json categories.json; do
  if [ ! -f "/data/$f" ] && [ -f "/app/defaults/$f" ]; then
    cp "/app/defaults/$f" "/data/$f"
  fi
done
if [ ! -f /data/version ] && [ -f /app/version ]; then
  cp /app/version /data/version
fi

python3 /app/server.py &
PY_PID=$!

nginx -g 'daemon off;' &
NGINX_PID=$!

term_handler() {
  kill -TERM "$PY_PID" "$NGINX_PID" 2>/dev/null
  wait "$PY_PID" 2>/dev/null
  wait "$NGINX_PID" 2>/dev/null
  exit 0
}
trap 'term_handler' TERM INT QUIT HUP

while kill -0 "$PY_PID" 2>/dev/null && kill -0 "$NGINX_PID" 2>/dev/null; do
  sleep 1
done

kill -TERM "$PY_PID" "$NGINX_PID" 2>/dev/null
wait "$PY_PID" 2>/dev/null
wait "$NGINX_PID" 2>/dev/null
