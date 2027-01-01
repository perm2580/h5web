#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
wgame - 轻量账号与存档后端
仅使用 Python 标准库，零第三方依赖。

存储架构（v1.001 起）：
  data/users.txt              明文用户列表：用户名 密码 存档目录（每行一个，可手动编辑）
  data/<userID>/save.json          该用户游戏进度
  data/<userID>/hidden.json        该用户首页隐藏的游戏 id
  data/<userID>/backups/*.json     该用户存档备份（保留最近 5 份）
  data/<userID>/log/*.log          该用户游戏日志（12:00 基准清理，仅游戏加载时检测一次）
  data/sessions.json          登录会话（重启不掉线）
  data/chat.json              聊天室记录

启动时全量读入内存；每次变更即时写回对应小文件；停止时兜底全量保存。
"""
import os
import re
import json
import time
import stat
import string
import signal
import shutil
import datetime
import threading
import atexit
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

_APP_DIR = os.path.dirname(os.path.abspath(__file__))
_REPO_DIR = os.path.dirname(_APP_DIR)


def _pick_dir(env_key, container_default, local_default):
    """优先环境变量；容器路径不存在时回退到仓库内相对路径，保证本地直接启动即可用。"""
    v = os.environ.get(env_key)
    if v:
        return v
    if os.path.isdir(container_default):
        return container_default
    if local_default and os.path.exists(local_default):
        return local_default
    return container_default


DATA_DIR = _pick_dir("DATA_DIR", "/data", os.path.join(_REPO_DIR, "data"))
DEFAULTS_DIR = _pick_dir("DEFAULTS_DIR", "/app/defaults", os.path.join(_REPO_DIR, "data"))
APP_VERSION_FILE = _pick_dir("APP_VERSION_FILE", "/app/version", os.path.join(_REPO_DIR, "VERSION"))
USERS_FILE = os.path.join(DATA_DIR, "users.txt")
SESSIONS_FILE = os.path.join(DATA_DIR, "sessions.json")
CHAT_FILE = os.path.join(DATA_DIR, "chat.json")
GAMES_FILE = os.path.join(DATA_DIR, "games.json")
CATEGORIES_FILE = os.path.join(DATA_DIR, "categories.json")
VERSION_FILE = os.path.join(DATA_DIR, "version")
FALLBACK_VERSION = "1.028"
# users.txt：空格分隔 4 列，首行为注释标题；第 4 列 admin 为管理员，- 为占位符（缺省按普通用户）
USERS_HEADER = "# wgame users.txt | username password <save_dir> <role: admin/->"
USER_ROLE_ADMIN = "admin"
USER_ROLE_PLACEHOLDER = "-"
CATEGORY_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
GAME_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
PORT = int(os.environ.get("PORT", "5000"))
MAX_BACKUPS = 5
MAX_SAVE_BYTES = 8 * 1024 * 1024
# 日志存储与清理规则：用户目录下 log/，每天 12:00（默认 UTC+8，可由 LOG_TZ_OFFSET 覆盖）为基准
LOG_DIR_NAME = "log"
LOG_TZ_OFFSET = int(os.environ.get("LOG_TZ_OFFSET", "8"))
LOG_GAME_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
LOG_SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
LOG_FILE_RE = re.compile(r"^[A-Za-z0-9_-]+\.log$")
LOG_MAX_FILE_BYTES = 1024 * 1024
LOG_MAX_APPEND_BYTES = 256 * 1024

USER_RE = re.compile(r"^[A-Za-z0-9]{1,32}$")
PWD_CHARS = set(string.ascii_letters + string.digits + string.punctuation)
LOCK = threading.RLock()

# ---------------- 内存状态 ----------------
USERS = {}     # username -> {"password":str, "dir":str, "role":str}
SAVES = {}     # username -> dict(存档)
CATEGORIES = []  # 分类清单（内存态，写时原子落盘）
GAME_LIST = []   # 游戏清单（内存态，写时原子落盘）
HIDDEN = {}    # username -> set(game_id)
BACKUPS = {}   # username -> list of {"id":int,"ts":int,"data":dict}
SESSIONS = {}  # token -> username
MESSAGES = []  # list of dict


# ---------------- 工具 ----------------
def valid_pwd(p):
    return 1 <= len(p) <= 128 and all(ch in PWD_CHARS for ch in p)


def valid_dir(d):
    return bool(USER_RE.match(d or ""))


def user_dir(username):
    return os.path.join(DATA_DIR, USERS[username]["dir"])


def atomic_write(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, path)


def write_users():
    lines = [USERS_HEADER + "\n"]
    for u, info in USERS.items():
        role = info.get("role", USER_ROLE_PLACEHOLDER)
        lines.append(f"{u} {info['password']} {info['dir']} {role}\n")
    atomic_write(USERS_FILE, "".join(lines))


def write_categories():
    atomic_write(CATEGORIES_FILE, json.dumps(CATEGORIES, ensure_ascii=False, indent=2) + "\n")


def write_games():
    atomic_write(GAMES_FILE, json.dumps(GAME_LIST, ensure_ascii=False, indent=2) + "\n")


def is_admin(username):
    info = USERS.get(username)
    return bool(info and info.get("role") == USER_ROLE_ADMIN)


def refresh_login_user(username):
    """登录时按 users.txt 复核一次该账号属性（密码/存档目录/角色）。
    管理员授权改文件后无需重启容器，重新登录即生效；只更新内存里已有的账号，不动会话与存档。"""
    if not os.path.exists(USERS_FILE):
        return
    try:
        with open(USERS_FILE, encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                parts = s.split()
                if len(parts) < 2 or parts[0] != username:
                    continue
                d = parts[2] if len(parts) >= 3 and valid_dir(parts[2]) else username
                role = parts[3] if len(parts) >= 4 and parts[3] == USER_ROLE_ADMIN else USER_ROLE_PLACEHOLDER
                with LOCK:
                    if username in USERS:
                        USERS[username]["password"] = parts[1]
                        USERS[username]["dir"] = d
                        USERS[username]["role"] = role
                return
    except OSError:
        pass


def category_by_id(cid):
    return next((c for c in CATEGORIES if c.get("id") == cid), None)


def game_by_id(gid):
    return next((g for g in GAME_LIST if str(g.get("id")) == str(gid)), None)


def write_save(u):
    d = user_dir(u)
    os.makedirs(d, exist_ok=True)
    atomic_write(os.path.join(d, "save.json"),
                 json.dumps(SAVES.get(u, {}), ensure_ascii=False))


def write_hidden(u):
    d = user_dir(u)
    os.makedirs(d, exist_ok=True)
    atomic_write(os.path.join(d, "hidden.json"),
                 json.dumps(sorted(HIDDEN.get(u, set())), ensure_ascii=False))


def write_backups(u):
    d = os.path.join(user_dir(u), "backups")
    os.makedirs(d, exist_ok=True)
    keep = BACKUPS.get(u, [])
    for b in keep:
        atomic_write(os.path.join(d, f"{b['id']}.json"),
                     json.dumps({"id": b["id"], "ts": b["ts"], "data": b["data"]},
                                ensure_ascii=False))
    # 删除超出保留数的旧文件
    keep_ids = {b["id"] for b in keep}
    for name in os.listdir(d):
        if name.endswith(".json"):
            bid = name[:-5]
            if bid.isdigit() and int(bid) not in keep_ids:
                try:
                    os.remove(os.path.join(d, name))
                except OSError:
                    pass


def write_sessions():
    atomic_write(SESSIONS_FILE, json.dumps(SESSIONS, ensure_ascii=False))


def write_chat():
    atomic_write(CHAT_FILE, json.dumps(MESSAGES[-200:], ensure_ascii=False))


def save_all():
    try:
        with LOCK:
            write_users()
            write_sessions()
            write_chat()
            for u in USERS:
                write_save(u)
                write_hidden(u)
                write_backups(u)
    except Exception as e:
        print("save_all error:", e, flush=True)


# ---------------- 用户日志（服务器用户目录 log/） ----------------
def user_log_dir(username):
    return os.path.join(user_dir(username), LOG_DIR_NAME)


def log_file_path(username, game, session):
    """文件名严格白名单，禁止路径穿越；格式 <game>-<session>.log。"""
    if not LOG_GAME_RE.match(game or "") or not LOG_SESSION_RE.match(session or ""):
        return None
    return os.path.join(user_log_dir(username), f"{game}-{session}.log")


def log_cutoff(now_ts=None):
    """以每天 12:00 为基准计算过期时间阈值。
    今天 12:00 之后 -> 返回昨天 12:00 的时间戳；今天 12:00 之前 -> 返回 None（跳过清理）。
    """
    tz = datetime.timezone(datetime.timedelta(hours=LOG_TZ_OFFSET))
    now = datetime.datetime.fromtimestamp(now_ts if now_ts is not None else time.time(), tz)
    today_noon = now.replace(hour=12, minute=0, second=0, microsecond=0)
    if now < today_noon:
        return None
    return (today_noon - datetime.timedelta(days=1)).timestamp()


def cleanup_expired_logs(username, game, now_ts=None):
    """仅在对应游戏加载时检测一次：满足时间窗口才删除 mtime 早于昨天 12:00 的该游戏日志。
    无符合条件的文件时不做任何删除；不设后台定时任务，不扫描其他用户目录。
    """
    cutoff = log_cutoff(now_ts)
    if cutoff is None:
        return {"checked": False, "removed": [], "cutoff": None}
    d = user_log_dir(username)
    if not os.path.isdir(d):
        return {"checked": True, "removed": [], "cutoff": int(cutoff)}
    prefix = game + "-"
    removed = []
    for name in sorted(os.listdir(d)):
        if not LOG_FILE_RE.match(name) or not name.startswith(prefix):
            continue
        p = os.path.join(d, name)
        try:
            st = os.stat(p)
        except OSError:
            continue
        if not stat.S_ISREG(st.st_mode) or st.st_mtime >= cutoff:
            continue
        try:
            os.remove(p)
            removed.append(name)
        except OSError:
            pass
    return {"checked": True, "removed": removed, "cutoff": int(cutoff)}


def write_log(username, game, session, text):
    """增量追加用户日志；首次写入头部；单文件达到上限后停止追加。"""
    p = log_file_path(username, game, session)
    if not p:
        return None, "INVALID_SESSION"
    data = str(text if text is not None else "")
    raw = data.encode("utf-8")
    if len(raw) > LOG_MAX_APPEND_BYTES:
        return None, "TOO_LARGE"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    existed = os.path.exists(p)
    size = os.path.getsize(p) if existed else 0
    if size >= LOG_MAX_FILE_BYTES:
        return os.path.basename(p), "TRUNCATED"
    with open(p, "a", encoding="utf-8") as f:
        if not existed:
            f.write(f"# {game} log | session={session} | tz=UTC{LOG_TZ_OFFSET:+d} | levels=DEBUG/INFO/WARN/ERROR\n")
        if raw and size + len(raw) > LOG_MAX_FILE_BYTES:
            keep = raw[:LOG_MAX_FILE_BYTES - size].decode("utf-8", "ignore")
            f.write(keep)
            f.write("\n# 单文件达到 1MB 上限，已停止追加\n")
            return os.path.basename(p), "TRUNCATED"
        if raw:
            f.write(data + ("" if data.endswith("\n") else "\n"))
    return os.path.basename(p), "OK"


# ---------------- 启动加载 ----------------
def read_json_file(path, fallback):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def _read_startup_version():
    """容器启动时读取一次镜像内版本号，之后全进程使用内存值，请求期不再读盘。"""
    try:
        with open(APP_VERSION_FILE, encoding="utf-8") as f:
            v = f.read().strip()
        if v:
            return v
    except OSError:
        pass
    return FALLBACK_VERSION


APP_VERSION = _read_startup_version()


def get_version():
    return APP_VERSION


def init_defaults():
    """首次启动从 /app/defaults 与 /app/version 初始化 /data；版本文件每次启动同步为镜像版本。"""
    os.makedirs(DATA_DIR, exist_ok=True)
    for name in ("games.json", "categories.json"):
        dst = os.path.join(DATA_DIR, name)
        src = os.path.join(DEFAULTS_DIR, name)
        if not os.path.exists(dst) and os.path.exists(src):
            shutil.copyfile(src, dst)
    atomic_write(VERSION_FILE, APP_VERSION + "\n")


def load_all():
    init_defaults()

    # 用户列表：用户名 密码 存档目录 角色（首行标题与空行跳过；兼容旧 3 列格式）
    if os.path.exists(USERS_FILE):
        with open(USERS_FILE, encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                parts = s.split()
                if len(parts) < 2:
                    continue
                u, p = parts[0], parts[1]
                d = parts[2] if len(parts) >= 3 and valid_dir(parts[2]) else u
                role = parts[3] if len(parts) >= 4 and parts[3] == USER_ROLE_ADMIN else USER_ROLE_PLACEHOLDER
                if not valid_dir(u):
                    continue
                USERS[u] = {"password": p, "dir": d, "role": role}

    CATEGORIES.extend(read_json_file(CATEGORIES_FILE, []) or [])
    GAME_LIST.extend(read_json_file(GAMES_FILE, []) or [])

    for u, info in list(USERS.items()):
        d = user_dir(u)
        os.makedirs(os.path.join(d, "backups"), exist_ok=True)
        sp = os.path.join(d, "save.json")
        if os.path.exists(sp):
            try:
                SAVES[u] = json.load(open(sp, encoding="utf-8"))
            except Exception:
                SAVES[u] = {}
        hp = os.path.join(d, "hidden.json")
        if os.path.exists(hp):
            try:
                HIDDEN[u] = set(json.load(open(hp, encoding="utf-8")))
            except Exception:
                HIDDEN[u] = set()
        bd = os.path.join(d, "backups")
        blist = []
        for name in sorted(os.listdir(bd)):
            if name.endswith(".json"):
                try:
                    obj = json.load(open(os.path.join(bd, name), encoding="utf-8"))
                    blist.append({"id": int(obj["id"]), "ts": int(obj["ts"]),
                                  "data": obj.get("data", {})})
                except Exception:
                    pass
        BACKUPS[u] = blist[-MAX_BACKUPS:]

    if os.path.exists(SESSIONS_FILE):
        try:
            loaded = json.load(open(SESSIONS_FILE, encoding="utf-8"))
            if isinstance(loaded, dict):
                SESSIONS.update(loaded)
        except Exception:
            pass

    if os.path.exists(CHAT_FILE):
        try:
            loaded = json.load(open(CHAT_FILE, encoding="utf-8"))
            if isinstance(loaded, list):
                MESSAGES.extend(loaded[-200:])
        except Exception:
            pass

    # 首次启动落一次盘，确保文件结构存在
    save_all()


load_all()


def on_exit(signum=None, frame=None):
    save_all()
    if signum is not None:
        raise SystemExit(0)


signal.signal(signal.SIGTERM, on_exit)
signal.signal(signal.SIGINT, on_exit)
atexit.register(save_all)


# ---------------- HTTP 处理 ----------------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_attachment(self, name, data):
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Disposition", f'attachment; filename="{name}"')
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length", 0))
        except ValueError:
            n = 0
        if n <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def _user_by_token(self, token):
        if not token:
            return None
        with LOCK:
            return SESSIONS.get(token)

    def _new_token(self, username):
        token = secrets.token_hex(24)
        with LOCK:
            SESSIONS[token] = username
            write_sessions()
        return token

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        d = self._body()

        if path == "/api/categories" or path.startswith("/api/categories/"):
            return self.handle_categories("POST", path, d)

        if path == "/api/register":
            username = str(d.get("username", "")).strip()
            password = str(d.get("password", ""))
            if not USER_RE.match(username):
                return self._send({"ok": False, "error": "用户名仅允许字母和数字(1-32位)"}, 400)
            if not valid_pwd(password):
                return self._send({"ok": False, "error": "密码仅允许字母、数字、英文标点(1-128位)"}, 400)
            with LOCK:
                if username in USERS:
                    return self._send({"ok": False, "error": "用户名已存在"}, 400)
                USERS[username] = {"password": password, "dir": username, "role": USER_ROLE_PLACEHOLDER}
                os.makedirs(os.path.join(user_dir(username), "backups"), exist_ok=True)
                SAVES[username] = {}
                HIDDEN[username] = set()
                BACKUPS[username] = []
                write_users()
            return self._send({"ok": True, "token": self._new_token(username), "username": username,
                               "isAdmin": is_admin(username)})

        if path == "/api/login":
            # 登录时检查一次账号属性，返回是否管理员；后续写接口按 USERS 中的 role 复核
            username = str(d.get("username", "")).strip()
            password = str(d.get("password", ""))
            refresh_login_user(username)  # 改 users.txt 后免重启生效
            with LOCK:
                info = USERS.get(username)
            if not info or info["password"] != password:
                return self._send({"ok": False, "error": "账号或密码错误"}, 400)
            return self._send({"ok": True, "token": self._new_token(username), "username": username,
                               "isAdmin": is_admin(username)})

        if path == "/api/logout":
            token = str(d.get("token", ""))
            with LOCK:
                if token in SESSIONS:
                    del SESSIONS[token]
                    write_sessions()
            return self._send({"ok": True})

        if path == "/api/save":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            data = d.get("data")
            if not isinstance(data, dict):
                return self._send({"ok": False, "error": "存档格式错误"}, 400)
            if len(json.dumps(data, ensure_ascii=False).encode("utf-8")) > MAX_SAVE_BYTES:
                return self._send({"ok": False, "error": "存档过大"}, 400)
            with LOCK:
                SAVES[user] = data
                write_save(user)
            return self._send({"ok": True})

        if path == "/api/hidden":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            hidden = d.get("hidden")
            if not isinstance(hidden, list):
                return self._send({"ok": False, "error": "格式错误"}, 400)
            with LOCK:
                HIDDEN[user] = set(str(x) for x in hidden)
                write_hidden(user)
            return self._send({"ok": True})

        if path == "/api/backup":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            with LOCK:
                bid = int(time.time() * 1000)
                entry = {"id": bid, "ts": int(time.time()),
                         "data": json.loads(json.dumps(SAVES.get(user, {})))}
                BACKUPS.setdefault(user, []).append(entry)
                BACKUPS[user] = BACKUPS[user][-MAX_BACKUPS:]
                write_backups(user)
            return self._send({"ok": True, "id": bid})

        if path == "/api/restore":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            try:
                bid = int(d.get("id"))
            except (TypeError, ValueError):
                return self._send({"ok": False, "error": "参数错误"}, 400)
            with LOCK:
                target = next((b for b in BACKUPS.get(user, []) if b["id"] == bid), None)
                if not target:
                    return self._send({"ok": False, "error": "备份不存在"}, 404)
                SAVES[user] = json.loads(json.dumps(target["data"]))
                write_save(user)
            return self._send({"ok": True})

        if path == "/api/chat":
            qs = parse_qs(parsed.query)
            action = (qs.get("action") or [d.get("action", "list")])[0]
            if action == "send":
                content = str(d.get("content", "")).strip()
                username = str(d.get("username", "")).strip()[:32] or "匿名"
                if not content:
                    return self._send({"ok": False, "error": "EMPTY_CONTENT"})
                with LOCK:
                    MESSAGES.append({"id": int(time.time() * 1000), "username": username,
                                     "content": content[:500], "created_at": int(time.time())})
                    write_chat()
                return self._send({"ok": True})
            return self._send({"ok": False, "error": "UNKNOWN_ACTION"})

        if path == "/api/log":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            game = str(d.get("game", "lc100g"))
            action = str(d.get("action", "append"))
            if not LOG_GAME_RE.match(game):
                return self._send({"ok": False, "error": "游戏标识错误"}, 400)
            session = str(d.get("session", ""))
            if action in ("init", "append", "delete") and not LOG_SESSION_RE.match(session):
                return self._send({"ok": False, "error": "会话标识错误"}, 400)
            with LOCK:
                if action == "cleanup":
                    return self._send({"ok": True, **cleanup_expired_logs(user, game)})
                if action == "delete":
                    p = log_file_path(user, game, session)
                    if p and os.path.isfile(p):
                        try:
                            os.remove(p)
                        except OSError:
                            pass
                    return self._send({"ok": True})
                if action in ("init", "append"):
                    name, status = write_log(user, game, session, "" if action == "init" else d.get("text", ""))
                    if name is None:
                        return self._send({"ok": False, "error": status}, 400)
                    return self._send({"ok": True, "file": name, "path": LOG_DIR_NAME + "/" + name, "status": status})
            return self._send({"ok": False, "error": "UNKNOWN_ACTION"}, 400)

        if path == "/api/log/delete":
            user = self._user_by_token(d.get("token"))
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            name = str(d.get("name", ""))
            if not LOG_FILE_RE.match(name):
                return self._send({"ok": False, "error": "文件名错误"}, 400)
            with LOCK:
                try:
                    os.remove(os.path.join(user_log_dir(user), name))
                except OSError:
                    pass
            return self._send({"ok": True})

        return self._send({"ok": False, "error": "NOT_FOUND"}, 404)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/version":
            return self._send({"ok": True, "version": get_version()})

        if path == "/api/games":
            with LOCK:
                return self._send({"ok": True, "games": json.loads(json.dumps(GAME_LIST))})

        if path == "/api/categories":
            with LOCK:
                return self._send({"ok": True, "categories": json.loads(json.dumps(CATEGORIES))})

        if path == "/api/save":
            user = self._user_by_token((qs.get("token") or [None])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            with LOCK:
                return self._send({"ok": True, "data": json.loads(json.dumps(SAVES.get(user, {})))})

        if path == "/api/hidden":
            user = self._user_by_token((qs.get("token") or [None])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            with LOCK:
                return self._send({"ok": True, "hidden": sorted(HIDDEN.get(user, set()))})

        if path == "/api/backups":
            user = self._user_by_token((qs.get("token") or [None])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            with LOCK:
                lst = [{"id": b["id"], "ts": b["ts"]} for b in sorted(BACKUPS.get(user, []), key=lambda x: -x["id"])]
            return self._send({"ok": True, "backups": lst})

        if path == "/api/users":
            # 供账号中心展示用户列表（仅用户名与目录，不含密码）
            with LOCK:
                lst = [{"username": u, "dir": i["dir"]} for u, i in USERS.items()]
            return self._send({"ok": True, "users": lst})

        if path == "/api/me":
            user = self._user_by_token((qs.get("token") or [None])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            return self._send({"ok": True, "username": user, "isAdmin": is_admin(user)})

        if path == "/api/chat":
            action = (qs.get("action") or ["list"])[0]
            if action == "list":
                # 只返回 since_id 之后的新消息，避免前端轮询重复追加已渲染的消息
                try:
                    since_id = int((qs.get("since_id") or ["0"])[0])
                except (ValueError, TypeError):
                    since_id = 0
                with LOCK:
                    msgs = [m for m in MESSAGES
                            if isinstance(m, dict) and int(m.get("id", 0)) > since_id]
                    msgs = msgs[-50:]
                return self._send({"ok": True, "messages": msgs})
            return self._send({"ok": False, "error": "UNKNOWN_ACTION"})

        if path == "/api/logs":
            user = self._user_by_token((qs.get("token") or [self.headers.get("X-Token")])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            d = user_log_dir(user)
            lst = []
            if os.path.isdir(d):
                for name in os.listdir(d):
                    if not LOG_FILE_RE.match(name):
                        continue
                    p = os.path.join(d, name)
                    try:
                        st = os.stat(p)
                        if not stat.S_ISREG(st.st_mode):
                            continue
                        lst.append({"name": name, "size": st.st_size, "mtime": int(st.st_mtime)})
                    except OSError:
                        continue
            lst.sort(key=lambda x: -x["mtime"])
            return self._send({"ok": True, "logs": lst[:50], "dir": LOG_DIR_NAME + "/"})

        if path == "/api/log/download":
            user = self._user_by_token((qs.get("token") or [self.headers.get("X-Token")])[0])
            if not user:
                return self._send({"ok": False, "error": "未登录"}, 401)
            name = (qs.get("name") or [""])[0]
            if not LOG_FILE_RE.match(name):
                return self._send({"ok": False, "error": "文件名错误"}, 400)
            p = os.path.join(user_log_dir(user), name)
            try:
                with open(p, "rb") as f:
                    data = f.read()
            except OSError:
                return self._send({"ok": False, "error": "日志不存在"}, 404)
            return self._send_attachment(name, data)

        return self._send({"ok": False, "error": "NOT_FOUND"}, 404)


    # ---------------- 分类管理（仅管理员） ----------------
    def _require_admin(self, body):
        user = self._user_by_token(body.get("token"))
        if not user:
            return self._send({"ok": False, "error": "未登录"}, 401)
        if not is_admin(user):
            return self._send({"ok": False, "error": "FORBIDDEN"}, 403)
        return user

    def handle_categories(self, method, path, body):
        """分类创建 / 修改 / 删除；仅 users.txt 第 4 列为 admin 的账号可操作。"""
        denied = self._require_admin(body)
        if not isinstance(denied, str):
            return denied
        cid = path[len("/api/categories/"):] if path.startswith("/api/categories/") else ""
        with LOCK:
            if method == "POST":
                name = str(body.get("name", "")).strip()
                if not (1 <= len(name) <= 24):
                    return self._send({"ok": False, "error": "分类名称需 1-24 字"}, 400)
                if any(c.get("name") == name for c in CATEGORIES):
                    return self._send({"ok": False, "error": "分类名称已存在"}, 400)
                try:
                    sort = int(body.get("sort", 0))
                except (TypeError, ValueError):
                    return self._send({"ok": False, "error": "排序需为整数"}, 400)
                new_id = "cat_" + secrets.token_hex(4)
                CATEGORIES.append({"id": new_id, "name": name, "sort": sort})
                write_categories()
                return self._send({"ok": True, "id": new_id, "categories": CATEGORIES})
            if method == "PUT":
                if not CATEGORY_ID_RE.match(cid):
                    return self._send({"ok": False, "error": "分类 id 错误"}, 400)
                cat = category_by_id(cid)
                if not cat:
                    return self._send({"ok": False, "error": "分类不存在"}, 404)
                if "name" in body:
                    name = str(body.get("name", "")).strip()
                    if not (1 <= len(name) <= 24):
                        return self._send({"ok": False, "error": "分类名称需 1-24 字"}, 400)
                    if any(c.get("name") == name and c.get("id") != cid for c in CATEGORIES):
                        return self._send({"ok": False, "error": "分类名称已存在"}, 400)
                    cat["name"] = name
                if "sort" in body:
                    try:
                        cat["sort"] = int(body.get("sort"))
                    except (TypeError, ValueError):
                        return self._send({"ok": False, "error": "排序需为整数"}, 400)
                # 首页按 category 字符串分组，分类改名时同步游戏清单
                for g in GAME_LIST:
                    if g.get("categoryId") == cid:
                        g["category"] = cat["name"]
                write_categories()
                write_games()
                return self._send({"ok": True, "categories": CATEGORIES, "games": GAME_LIST})
            if method == "DELETE":
                if not CATEGORY_ID_RE.match(cid):
                    return self._send({"ok": False, "error": "分类 id 错误"}, 400)
                if cid == "cat_default":
                    return self._send({"ok": False, "error": "默认分类不可删除"}, 400)
                cat = category_by_id(cid)
                if not cat:
                    return self._send({"ok": False, "error": "分类不存在"}, 404)
                default = category_by_id("cat_default") or {"name": "默认"}
                for g in GAME_LIST:
                    if g.get("categoryId") == cid:
                        g["categoryId"] = "cat_default"
                        g["category"] = default.get("name", "默认")
                CATEGORIES[:] = [c for c in CATEGORIES if c.get("id") != cid]
                write_categories()
                write_games()
                return self._send({"ok": True, "categories": CATEGORIES, "games": GAME_LIST})
        return self._send({"ok": False, "error": "UNKNOWN_ACTION"}, 400)

    def handle_game_update(self, method, path, body):
        """游戏归属分类 / 排序 / 名称修改；仅管理员。"""
        denied = self._require_admin(body)
        if not isinstance(denied, str):
            return denied
        gid = path[len("/api/games/"):]
        if not GAME_ID_RE.match(gid):
            return self._send({"ok": False, "error": "游戏 id 错误"}, 400)
        with LOCK:
            game = game_by_id(gid)
            if not game:
                return self._send({"ok": False, "error": "游戏不存在"}, 404)
            if "categoryId" in body:
                cid = str(body.get("categoryId", ""))
                cat = category_by_id(cid)
                if not cat:
                    return self._send({"ok": False, "error": "分类不存在"}, 400)
                game["categoryId"] = cid
                game["category"] = cat.get("name", "默认")
            if "sort" in body:
                try:
                    game["sort"] = int(body.get("sort"))
                except (TypeError, ValueError):
                    return self._send({"ok": False, "error": "排序需为整数"}, 400)
            if "name" in body:
                name = str(body.get("name", "")).strip()
                if not (1 <= len(name) <= 64):
                    return self._send({"ok": False, "error": "游戏名称需 1-64 字"}, 400)
                game["name"] = name
            write_games()
            return self._send({"ok": True, "games": GAME_LIST})

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._body()
        if path == "/api/categories" or path.startswith("/api/categories/"):
            return self.handle_categories("PUT", path, body)
        if path.startswith("/api/games/"):
            return self.handle_game_update("PUT", path, body)
        return self._send({"ok": False, "error": "NOT_FOUND"}, 404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._body()
        if path.startswith("/api/categories/"):
            return self.handle_categories("DELETE", path, body)
        return self._send({"ok": False, "error": "NOT_FOUND"}, 404)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.serve_forever()
