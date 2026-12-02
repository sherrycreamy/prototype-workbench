#!/bin/zsh -l
# 原型工作台 · 双击启动
# 说明：双击本文件即可启动；关闭这个终端窗口就停止服务。
# 想放桌面：把本文件拖到桌面，或拖到 Dock 上。
#
# 为什么要在脚本里挑 Node：better-sqlite3 是原生模块，按某个 Node 大版本的
# ABI 编译，换版本会 ERR_DLOPEN_FAILED。双击时 Terminal 用的是你交互 shell 的
# Node（nvm default），可能和安装依赖时用的不是同一个，所以这里现场探测。

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR" || exit 1

PORT="${SD_PORT:-4321}"
URL="http://127.0.0.1:$PORT"
DATA_DIR="${SD_DATA_DIR:-$HOME/SpaceDesignLocal}"

pause() { echo ""; read -r "?按回车关闭…"; }

echo "原型工作台"
echo "项目：$APP_DIR"
echo "数据：$DATA_DIR"
echo "地址：$URL"
echo ""

# 1. 依赖缺失时先装（用当前 PATH 的 node 装，装完再挑运行时）
if [[ ! -d node_modules ]]; then
  echo "首次运行，正在安装依赖（几分钟）…"
  npm install || { echo "依赖安装失败。"; pause; exit 1; }
fi

# 2. 已经在跑就直接开浏览器，避免端口冲突
if [[ -n "$(lsof -ti:$PORT 2>/dev/null)" ]]; then
  echo "端口 $PORT 已有服务在跑，直接打开页面。"
  open "$URL"
  exit 0
fi

# 3. 挑一个真能打开数据库的 Node（不是 require 成功就算，要真的 new Database）
probe() { "$1" -e "const D=require('better-sqlite3'); new D(':memory:').close()" >/dev/null 2>&1; }

candidate_nodes() {
  local -a cands
  [[ -n "$(command -v node 2>/dev/null)" ]] && cands+=("$(command -v node)")
  cands+=("$HOME/.workbuddy/binaries/node/versions/"*/bin/node(N))
  cands+=("$HOME/.nvm/versions/node/"*/bin/node(N))
  cands+=(/opt/homebrew/bin/node(N) /usr/local/bin/node(N))
  print -rl -- $cands
}

pick_node() {
  local c
  for c in ${(f)"$(candidate_nodes)"}; do
    if probe "$c"; then
      print -r -- "$c"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(pick_node)"
if [[ -z "$NODE_BIN" ]]; then
  echo "没有找到能加载数据库模块的 Node。"
  echo "当前默认的 node 是 $(node -v 2>/dev/null || echo '未找到')，原生模块和它不匹配。"
  echo ""
  echo "本机找到这些 Node："
  for c in ${(f)"$(candidate_nodes)"}; do
    printf "  %-10s %s\n" "$("$c" -v 2>/dev/null || echo '?')" "$c"
  done
  echo ""
  echo "任选一种解法："
  echo "  1) 用上面的某个 Node 直接启动（把路径抄进下面这行）："
  echo "     <node路径> server/dist/index.js"
  echo "  2) 在当前 Node 下重建原生模块（要联网下载预编译包，约 1 分钟）："
  echo "     npm rebuild better-sqlite3"
  pause
  exit 1
fi

DEFAULT_NODE="$(command -v node 2>/dev/null)"
if [[ "$NODE_BIN" != "$DEFAULT_NODE" ]]; then
  echo "Node：$("$NODE_BIN" -v)（$NODE_BIN）"
  echo "      默认的 $(node -v 2>/dev/null || echo node) 加载不了数据库模块，已自动换用这个。"
else
  echo "Node：$("$NODE_BIN" -v)"
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"

# 4. 产物缺失才构建
if [[ ! -f server/dist/index.js || ! -f web/dist/index.html ]]; then
  echo "正在构建（约 1 分钟）…"
  npm run build || { echo "构建失败，请把上面的报错发我。"; pause; exit 1; }
fi

# 5. 源码比产物新时提醒一句，不擅自重建
NEWER_SERVER="$(find server/src shared/src -type f \( -name '*.ts' -o -name '*.sql' \) -newer server/dist/index.js -print -quit 2>/dev/null)"
NEWER_WEB="$(find web/src -type f -name '*.ts*' -newer web/dist/index.html -print -quit 2>/dev/null)"
if [[ -n "$NEWER_SERVER" || -n "$NEWER_WEB" ]]; then
  echo "注意：源码有改动，当前跑的是旧构建。要生效先在终端执行 npm run build。"
  echo ""
fi

echo "启动中…（关闭本窗口即停止服务）"
echo ""
exec "$NODE_BIN" server/dist/index.js
