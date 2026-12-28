# SPEC — 模块化 H5 游戏门户实施规格

> 文档类型：implementation spec
> 状态：待执行
> 读者：云端执行 AI（无会话上下文）
> 本文件是自包含规格。执行方无需访问会话记录或参考源仓库即可开工，仅示例游戏产物需从参考源获取。
>
> **实现调整记录（20261222.1）**：聊天室前端模块已注释停用（后端 `/api/chat` 保留备用）；账号入口仅保留底部 tab 栏「账号」，右上角悬浮按钮已注释停用；`.chat-wrap`/`.chat-card` 样式因被 `#game-view` 复用而保留。
>
> **实现调整记录（1.001）**：前端访问端口改为 81，门户与镜像统一命名 `wgame`；移除数值修改器模块（`modifier.js`、tab、占位区块与 `#mod-fab` 按钮）。

---

## 1. 文档元信息

| 项 | 值 |
|---|---|
| 文档类型 | 实施规格（implementation spec） |
| 状态 | 待执行 |
| 参考源（只读） | GitHub 仓库 `perm2580/h5game-diy`，分支 `diy1`；H5 小游戏库，含账号进度同步、存档修改器、游戏管理、备份回滚、聊天室 |
| 参考源用途 | 设计参照 + 示例游戏产物来源；不是目标仓库 |
| 目标仓库 | 待指定；本阶段不推送、不上传镜像 |
| 凭据 | 本文件不含任何 token、key、密码；鉴权由执行环境自行提供 |

---

## 2. 目标与交付范围

在本地工作区 `C:/Users/User/WorkBuddy/2026-12-22-20-53-20/` 新建一份模块化 H5 游戏门户，参照参考源的前端视觉与账号体系设计。

| 项 | 决定 | 状态 |
|---|---|---|
| 后端 | Python 标准库 + 单容器 nginx，文件式存储，账号数据与参考源同构 | 实现 |
| 功能-账号 | 登录、注册、退出 | 实现 |
| 功能-大厅 | 游戏入口大厅（卡片、分类筛选、搜索） | 实现 |
| 功能-账号中心 | 存档同步、导出导入、游戏显示管理、备份回滚 | 实现 |
| 功能-历史 | 最近游玩记录 | 实现 |
| 功能-聊天室 | 消息收发与轮询 | 实现 |
| 功能-分类管理 | 分类创建/删除/修改、游戏归属分类 | 实现，仅 `users.txt` 第 4 列为 `admin` 的账号可用 |
| 游戏数据 | 仅 1 个示例游戏，其余入口不进首页 | 实现 |
| 推送/镜像上传 | 无 | 不执行 |

---

## 3. 架构决策

1. **同源硬约束**。首页 `http://host/` 与 iframe `http://host/game/<id>/index.html` 同协议、同主机、同端口，共享 `localStorage`。这是存档同步成立的前提。iframe 不得设置移除 `allow-same-origin` 的 `sandbox` 属性；游戏 src 使用根相对路径，禁止外域或绝对 URL。
2. **原生 ES Modules，无构建**。入口 `<script type="module" src="/web/js/main.js">`，模块间以 `import`/`export` 显式声明依赖。同源直托管，零打包器。代价：`file://` 下被 CORS 拦截，必须经 http 访问。
3. **游戏清单与分类由后端管理**。`GET /api/games`、`GET /api/categories`；数据落 `/data`，可写、可持久化。理由：分类需预留 CRUD，数据必须可写且受 API 管控。代价：首页依赖后端启动。
4. **单容器双进程**。Python 后端 + nginx，tini 作为 PID1 转发信号并回收僵尸进程。后端只服务 `/api/`，静态资源全由 nginx 承担。

---

## 4. 目录结构

### 4.1 本地工作区

```
C:/Users/User/WorkBuddy/2026-12-22-20-53-20/
├── SPEC.md                     本文件
├── VERSION                     如 1.001
├── index.html                  页面骨架（约 3–4KB）→ 容器 /index.html，用户访问时展示的首页
├── web/                        → 容器 /web/，网页组件文件
│   ├── css/
│   │   ├── tokens.css
│   │   ├── base.css
│   │   ├── layout.css
│   │   ├── components.css
│   │   └── overlays.css
│   └── js/
│       ├── main.js
│       ├── core/
│       │   ├── constants.js
│       │   ├── dom.js
│       │   ├── events.js
│       │   ├── api.js
│       │   ├── store.js
│       │   ├── state.js
│       │   └── router.js
│       ├── ui/
│       │   ├── toast.js
│       │   └── modal.js
│       └── features/
│           ├── auth.js
│           ├── save.js
│           ├── games.js
│           ├── history.js
│           ├── chat.js
│           ├── backup.js
│           └── categories.js     分类管理（仅管理员）
├── game/<id>/                  → 容器 /game/<id>/，游戏本体目录（01…99），仅 1 个示例游戏整目录
├── app/server.py               → 容器 /app/server.py
├── data/                       默认模板 + 本地开发数据，不打包进镜像；可映射至容器 /data
│   ├── games.json
│   └── categories.json
├── docker/
│   ├── Dockerfile
│   ├── nginx.conf
│   ├── entrypoint.sh
│   └── docker-compose.yml
└── .dockerignore               构建上下文根，非 docker/ 内
```

### 4.2 容器

```
/
├── index.html  首页文件（nginx root /，用户访问时展示的首页）
├── /web/       网页组件文件（css/、js/）
├── /game/      游戏本体目录（alias 暴露，同源）
│   └── <id>/   游戏 01…99 目录
├── /data/      用户数据卷，账号密码文件在此，可映射至其他位置
│   ├── users.txt
│   ├── sessions.json
│   ├── chat.json
│   ├── games.json
│   ├── categories.json
│   ├── version
│   └── <user>/ 用户存档目录（如 /data/001、/data/abc）
│       ├── save.json
│       ├── hidden.json
│       └── backups/<id>.json
└── /app/       server.py + 默认模板 + version
```

---

## 5. 文件清单与职责

### 5.1 CSS

| 文件 | 职责 |
|---|---|
| `web/css/tokens.css` | `:root` 变量、间距、圆角、字体、动画时长、`env(safe-area-inset-*)` |
| `web/css/base.css` | reset、星空背景、霓虹鼠标跟随层、滚动条、通用排版 |
| `web/css/layout.css` | header、view 切换、footer、bottom-nav、移动端安全区 |
| `web/css/components.css` | 卡片网格、`.play-btn`、按钮、徽章、分类标签、输入框、历史项、聊天气泡 |
| `web/css/overlays.css` | 登录注册、存档决策、账号中心、备份列表、分类占位、toast |

### 5.2 JS core

| 文件 | 职责 / 导出 |
|---|---|
| `web/js/core/constants.js` | `MANAGE_KEYS`、`STORAGE_KEYS`、`SESSION_KEYS`、`API_BASE` |
| `web/js/core/dom.js` | `$`、`$$`、`el()`、`escapeHtml()` |
| `web/js/core/events.js` | 事件总线 `on/off/emit` |
| `web/js/core/api.js` | `api(method, path, body)`：fetch 自动 JSON、携带 token、401 清登录态、统一报错 |
| `web/js/core/store.js` | localStorage/sessionStorage 读写封装 |
| `web/js/core/state.js` | 应用状态单例：view、games、hidden、categories、user、token |
| `web/js/core/router.js` | `navigate(view)`、hash 同步、bottom-nav 高亮、iframe 卸载 |

### 5.3 JS ui

| 文件 | 职责 / 导出 |
|---|---|
| `web/js/ui/toast.js` | `toast(msg, type)` |
| `web/js/ui/modal.js` | `openModal/closeModal`：遮罩、ESC、焦点管理 |

### 5.4 JS features

| 文件 | 职责 / 导出 | 状态 |
|---|---|---|
| `web/js/features/auth.js` | 登录/注册/退出、`GET /api/me`、账号中心入口 | 实现 |
| `web/js/features/save.js` | `collectSave/applySave/pushSave/pullSave/mergeSaves/askSaveDecision` | 实现 |
| `web/js/features/games.js` | `loadGames/buildCategories/renderCards`、卡片点击写历史并设 iframe src | 实现 |
| `web/js/features/history.js` | `played_history` 渲染、跳转、清空 | 实现 |
| `web/js/features/chat.js` | `GET/POST /api/chat`、轮询、`chat_username` | 实现 |
| `web/js/features/backup.js` | `GET /api/backups`、`POST /api/backup`、`POST /api/restore` | 实现 |
| `web/js/features/categories.js` | `listCategories/createCategory/updateCategory/deleteCategory/updateGame`，非管理员隐藏入口 | 实现（仅管理员） |

### 5.5 其他

| 文件 | 职责 |
|---|---|
| `web/js/main.js` | 装配入口：constants → ui → features → router 初始路由 → 启动 pushSave 定时器 → 全局事件 |
| `app/server.py` | 后端：账号/角色、会话、存档、隐藏、备份、聊天、版本、games/categories 读写与管理员鉴权 |
| `docker/Dockerfile` | 镜像构建 |
| `docker/nginx.conf` | 站点配置 |
| `docker/entrypoint.sh` | 容器启动脚本 |
| `docker/docker-compose.yml` | 本地运行与 `/data` 映射 |

依赖规则：`core` 不依赖 `feature`；`feature` 只依赖 `core` 与 `ui`；`main.js` 唯一负责装配，禁止循环依赖。

---

## 6. 数据契约

### 6.1 `/data/games.json`

数组，单条示例游戏。字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 游戏编号，如 `"01"` |
| `sort` | number | 排序权重，降序 |
| `name` | string | 游戏名 |
| `hint` | string | 一句话玩法说明 |
| `category` | string | 分类名，现有渲染按此字符串分组 |
| `categoryId` | string | 预留，指向 `categories.json` 的 id；不参与现有渲染 |
| `path` | string | 根相对路径，如 `/game/01/index.html`（同源关键） |
| `preview` | string | 预览图根相对路径，如 `/game/01/preview.png` |
| `orientation` | number | 0 竖屏，1 横屏 |

示例：

```json
[{"id":"01","sort":100,"name":"末日特工队","hint":"末日生存 / 特工炫战","category":"动作射击","categoryId":"cat_default","path":"/game/01/index.html","preview":"/game/01/preview.png","orientation":0}]
```

### 6.2 `/data/categories.json`

```json
[{"id":"cat_default","name":"默认","sort":0}]
```

### 6.3 `/data` 文件树

```
/data/
├── users.txt            明文，首行标题，之后每行「用户名 密码 存档目录 角色(admin/-)」
├── README.md            users.txt 等数据文件格式说明
├── sessions.json        token → username
├── chat.json            最近 200 条消息
├── games.json           游戏清单
├── categories.json      分类清单
├── version              版本号文本 YYYYMMDD.N
└── <user>/              用户存档目录，直接位于 /data 下（如 001、abc）
    ├── save.json        该用户 localStorage 全量存档
    ├── hidden.json      该用户隐藏的游戏 id 列表
    └── backups/<id>.json  存档备份，最多 5 份
```

---

## 7. API 契约

统一响应：`{"ok": bool, ...}`；错误 `{"ok": false, "error": string}`。

| 方法 | 路径 | 入参 | 出参 | 状态 |
|---|---|---|---|---|
| POST | `/api/register` | `{username, password}` | `{ok, username, token}` | 实现 |
| POST | `/api/login` | `{username, password}` | `{ok, username, token}` | 实现 |
| POST | `/api/logout` | `{token}` | `{ok}` | 实现 |
| GET | `/api/me?token=` | — | `{ok, username}` | 实现 |
| GET | `/api/users` | — | `{ok, users:[{username,dir}]}` | 实现 |
| GET | `/api/save?token=` | — | `{ok, data}` | 实现 |
| POST | `/api/save` | `{token, data}` | `{ok}` | 实现 |
| GET | `/api/hidden?token=` | — | `{ok, hidden:[]}` | 实现 |
| POST | `/api/hidden` | `{token, hidden:[]}` | `{ok}` | 实现 |
| GET | `/api/backups?token=` | — | `{ok, backups:[{id,ts}]}` | 实现 |
| POST | `/api/backup` | `{token}` | `{ok, id}` | 实现 |
| POST | `/api/restore` | `{token, id}` | `{ok}` | 实现 |
| GET | `/api/chat?action=list&since_id=` | — | `{ok, messages:[]}` | 实现 |
| POST | `/api/chat?action=send` | `{content, username}` | `{ok}` | 实现 |
| GET | `/api/version` | — | `{ok, version}` | 实现 |
| GET | `/api/games` | — | `{ok, games:[]}` | 实现 |
| GET | `/api/categories` | — | `{ok, categories:[]}` | 实现 |
| POST | `/api/categories` | `{token, name, sort?}` | `{ok, id, categories}`；非管理员 403 | 实现（管理员） |
| PUT | `/api/categories/<id>` | `{token, name?, sort?}` | `{ok, categories, games}`；同步游戏分组名 | 实现（管理员） |
| DELETE | `/api/categories/<id>` | `{token}` | `{ok, categories, games}`；默认分类不可删、游戏回落默认 | 实现（管理员） |
| PUT | `/api/games/<id>` | `{token, categoryId?, sort?, name?}` | `{ok, games}` | 实现（管理员） |
| POST | `/api/login` | `{username, password}` | `{ok, token, username, isAdmin}` | 实现 |

约束：用户名 `^[A-Za-z0-9]{1,32}$`；密码 1–128 位字母、数字、英文标点；存档上限 8MB；备份最多 5 份。`users.txt` 第 4 列 `admin` 为管理员、`-` 为占位符，缺省按普通用户；登录时检查一次属性并由 `/api/login`、`/api/me` 返回 `isAdmin`，分类写接口服务端复核。

---

## 8. 前端模块接口

### 8.1 存档同步

| 函数 | 签名 | 行为 |
|---|---|---|
| `collectSave` | `() => Record<string,string>` | 遍历 localStorage，排除 `MANAGE_KEYS` |
| `applySave` | `(data:Record<string,string>) => void` | 删除所有非管理键，写入 data（覆盖式） |
| `pushSave` | `(silent?:boolean) => Promise<void>` | POST `/api/save`，成功写 `h5_last_sync` |
| `pullSave` | `(silent?:boolean) => Promise<void>` | GET `/api/save`，`applySave` |
| `mergeSaves` | `(cloud,local) => object` | `Object.assign({}, cloud, local)`，同名键本机覆盖 |
| `askSaveDecision` | `(localCount,cloudCount) => Promise<'upload'\|'merge'\|'local'\|'cloud'\|'none'>` | 登录时存档决策 |

同步周期：`SYNC_INTERVAL = 4000` ms；额外触发 `visibilitychange(hidden)`、`beforeunload`、修改应用后、导入存档后。决策期 `syncPaused = true` 暂停上传。

### 8.2 游戏入口

| 函数 | 签名 | 行为 |
|---|---|---|
| `loadGames` | `() => Promise<void>` | GET `/api/games` + `/api/hidden` 过滤，sort 降序 / id 升序 |
| `buildCategories` | `() => void` | 按 `category` 字符串去重生成分类按钮 |
| `renderCards` | `(filter?:string) => void` | 渲染卡片网格 |

打开游戏：事件委托 `.play-btn[data-game]` → 写 `played_history` → `body.game-active` → iframe `src = path + '?mobile=1&v=' + Date.now()`；横屏调 `screen.orientation.lock('landscape')`。

**游戏内「返回首页」指向**：游戏运行在门户的 iframe 中，返回按钮不要设置 `location.href='/'`（只会改 iframe 自身，导致门户首页被套进 iframe），也不要用相对路径 `'../'`（会指向 `/game/`）。应通过同源 `postMessage` 通知门户退出游戏：

```js
window.parent.postMessage({ type: 'portal:home' }, window.location.origin);
```

`web/js/core/router.js` 监听同源 `portal:home` 消息后执行 `navigate('home')`，销毁 iframe 节点并压入 `#home` 历史，浏览器/手机返回键也随之正常。若游戏独立打开（非 iframe），兜底 `window.location.replace('/')` 即可。

### 8.3 预留接口

```js
listCategories()
createCategory({ name, sort })
updateCategory(id, patch)
deleteCategory(id)
```

### 8.4 存储键

| 存储 | 键 |
|---|---|
| localStorage | `h5_token`、`h5_user`、`h5_last_sync`、`played_history`、`chat_username` |
| sessionStorage | `h5_decision_pending` |
| `MANAGE_KEYS` | 上述全部；`collectSave` 必须排除 |

---

## 9. 后端改造点

### 9.1 原样复用

- Python 标准库零依赖，`http.server` 路由分发。
- 账号：register/login/logout、会话、me/users。
- 存档与隐藏：save、hidden。
- 备份：backups/backup/restore（最多 5 份）。
- 聊天：chat（list 按 `since_id` 只返回新消息）。
- 版本：`/api/version`。
- 存储引擎：内存全量加载 + 每次变更即时原子写（临时文件 rename）+ `atexit`/signal 兜底。
- 密码明文存储，仅自用。

### 9.2 改造

1. `DATA_DIR` 支持环境变量覆盖，默认 `/data`。
2. 新增 `GET /api/games`、`GET /api/categories`，读取 `/data` 下 JSON。
3. 实现 `handle_categories` 与 `handle_game_update` 的分类/游戏 CRUD，管理员鉴权 + 原子写盘；分类改名与归属调整同步 `games.json` 的 `category` 分组字符串。
4. 首次启动若 `/data/games.json`、`/data/categories.json`、`/data/version` 缺失，从 `/app/defaults/` 与 `/app/version` 初始化；幂等，不覆盖已有数据。
5. 后端不处理静态文件，只服务 `/api/`。

---

## 10. Docker 配置要点

### 10.1 nginx.conf（同源核心）

```nginx
server {
    listen 81;
    charset utf-8;
    client_max_body_size 10m;
    server_tokens off;
    root /;
    index index.html;

    location = / { try_files /index.html =404; add_header Cache-Control "no-cache"; }
    location = /index.html { add_header Cache-Control "no-cache"; }
    location ^~ /web/ { expires 1h; add_header Cache-Control "public"; }
    location ^~ /game/ {
        alias /game/;
        index index.html;
        autoindex off;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 30s;
    }
    location / { return 404; }

    gzip on;
    gzip_types text/plain text/css application/json application/javascript image/svg+xml;
}
```

`root /` 使 `/index.html` 与 `/web/` 直接命中；`location /` 返回 404，避免 `/data`（明文密码）、`/app` 被静态暴露。`location ^~ /game/` 与 `alias /game/` 尾斜杠必须成对；该块内不得使用 `try_files`。

### 10.2 Dockerfile

```dockerfile
FROM python:3.11-alpine
RUN apk add --no-cache nginx tini
COPY index.html /index.html
COPY web/ /web/
COPY game/ /game/
COPY app/server.py /app/server.py
COPY docker/nginx.conf /etc/nginx/http.d/default.conf
COPY docker/entrypoint.sh /entrypoint.sh
COPY data/*.json /app/defaults/
COPY VERSION /app/version
RUN chmod +x /entrypoint.sh
VOLUME /data
EXPOSE 81
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
```

### 10.3 entrypoint.sh

- `mkdir -p /data`（用户存档目录直接位于 `/data/<user>`，如 `/data/001`、`/data/abc`）。
- 缺文件则从 `/app/defaults/` 与 `/app/version` 初始化 `/data`（幂等）。
- 后台启动 `python3 /app/server.py` 与 `nginx -g 'daemon off;'`
- `trap` 转发 SIGTERM/SIGINT/QUIT/HUP 给子进程。
- 用 `kill -0` 轮询两子进程；任一退出则停掉另一个并退出。禁止 `wait -n`（NAS 休眠/备份场景会异常退出 147）。

### 10.4 docker-compose.yml

```yaml
#version: '3'
name: wgame
services:
  wgame:
    container_name: 81-wgame
    #container_name: wgame
    image: temp2580/wgame:1.023
    network_mode: bridge
    logging:
      options:
        max-size: 2m
        max-file: '1'
    ports:
      - "81:81"
    volumes:
      - ./DATA:/data
    restart: unless-stopped
    stop_grace_period: 30s
```

镜像从 Docker Hub 拉取（`temp2580/wgame:<VERSION>`），本地不构建；宿主机 `./DATA` 映射到容器内 `/data`。本地自建镜像仍可用 `docker build -f docker/Dockerfile -t wgame:<VERSION> .`。

### 10.5 .dockerignore

位于工作区根：`data/* !data/games.json !data/categories.json .git/ *.md **/__pycache__/ *.pyc`。

### 10.6 版本号

当前版本 `1.023`。写入 `VERSION` 文件；`/api/version` 读取同一文件；镜像 `wgame` 的 tag 使用同值，由 `.github/workflows/docker-publish.yml` 构建并推送至 Docker Hub。

---

## 11. 实施阶段

| 阶段 | 动作 | 产出 | 验收 |
|---|---|---|---|
| 1 | 建目录骨架、`VERSION`；从参考源下载 1 个示例游戏整目录到 `game/<id>/` | 完整目录树 | 目录核对；游戏内资源相对引用完整 |
| 2 | 迁移 `server.py` 到 `app/server.py`；DATA_DIR 可配；加 games/categories 只读接口与 501 骨架；模板初始化 | 可独立运行的后端 | 本地 `python app/server.py`，curl 测 register/login/save/hidden/backup/chat/version/games |
| 3 | CSS 五层 + core 七件 + ui 两件 + 瘦身 `index.html` | 门户骨架 | 起容器访问 `/`，霓虹/星空/网格/底栏/安全区正常 |
| 4 | 逐模块移植 auth → save → games → history → chat → backup | 全部核心功能 | 浏览器点测：注册登录、存档决策五选一、隐藏、备份回滚、聊天、历史、退出 |
| 5 | 写 `data/games.json` 单条 + `categories.json`；落地 categories 预留与 UI 占位 | 预留就位 | 首页只显示 1 个游戏；点占位按钮弹提示；现有功能不受影响 |
| 6 | 编写 Dockerfile/nginx.conf/entrypoint.sh/.dockerignore/docker-compose.yml，构建运行 | 镜像与容器 | `/`、`/web/`、`/api/` 与 `/game/` 均 200；`/data` 与 `/app` 返回 404；首页与 iframe 控制台验证共享同一 localStorage |
| 7 | 端到端回归 | 交付本地成品 | 注册→登录→决策→游玩→4 秒同步→备份回滚→聊天→隐藏→退出；重启容器后 `/data` 数据仍在 |

本地开发提示：ES Modules 与 iframe 同源均需 http，`/api/` 需反代；全程用阶段 6 的容器验证。

---

## 12. 约束与红线

1. **同源**：iframe src 用 `/game/<id>/index.html?mobile=1&v=...`；禁止外域、其他端口、`localhost` 与 `127.0.0.1` 混用；不加移除 `allow-same-origin` 的 sandbox；`collectSave()` 必须排除 `MANAGE_KEYS`。
2. **明文密码**：仅自用，严禁公网；compose 端口绑本机/内网，不做公网映射。
3. **示例游戏**：从参考源分支 `diy1` 整目录下载，保持内部相对引用；写死绝对路径需改相对路径；preview 图同目录；其余游戏不拷入。
4. **数据持久化**：挂载 `./data` 需读写权限；原子写 + atexit/signal 兜底，重启不丢。
5. **不推送**：本阶段不执行 `git push`、不构建上传镜像。目标仓库待指定；本阶段不推送。
6. **无凭据**：本规格与产出代码不含任何 token、key、密码；鉴权由执行环境提供。

---

## 13. 待定项

| 项 | 默认值 | 处理 |
|---|---|---|
| 示例游戏编号 | `01`（末日特工队） | 执行阶段 1 时确认；如需其他编号在此指定 |
| 目标仓库 | 未指定 | 推送阶段另行指定；本阶段不推送 |
| 分类修改方式 | 账号中心「分类管理」标签 | 仅管理员可见；授权在 `users.txt` 第 4 列写 `admin` |
