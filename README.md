# muse2api（个人定制版）

把 [muse.ai](https://muse.ai/) 网页端的多模态能力封装成 **OpenAI 兼容 API**：文本对话（流式）、文生图 / 图生图编辑、文生视频 / 图生视频，支持多账号池轮转、双层保活续期、管理面板与 Chrome 扩展导号。

本仓库基于上游 [`czg86389-hub/muse2api`](https://github.com/czg86389-hub/muse2api) **v1.6.20**（`05343ed`），在上游基础上做了两项本地定制，用于本机自用并接入 [Magpie](https://github.com/yetone/magpie)。

## 相比上游的改动

### 1. Cookie 导入支持 Cookie-Editor / EditThisCookie 的 JSON 数组

上游只认 `a=1; b=2` / JSON 对象 / 每行 `标签 | cookie串`。本版额外支持浏览器扩展导出的
**JSON 数组**（`[{name, value, domain, expirationDate, ...}, ...]`）：

- **自动按 `muse.ai` 域过滤**：`instagram.com` / `facebook.com` / `meta.com` 等无关 cookie 会被忽略
- **保留 `expirationDate`**：直接写进账号的 cookie 到期时间，账号卡片能显示真实剩余有效期
- 一次粘贴多个 JSON 数组 = 一次导入多个账号；单个数组导入时可用「账号标签」命名
- 「添加账号」与「更新 cookie」两个入口都支持

代码：`app.py` 的 `parse_cookie_export()` / `parse_batch()`，前端在 `web/` 下（`admin.html` 由 `tools/build_admin.py` 构建）。

### 2. 叠号式 `/api/auth/check` 滚动续期

上游保活只调用 `GET /api/session`（续 `hatch_vml` 48 小时），`hatch_sess`（主登录 cookie）只能靠
One-Tap 免密协议在临期时兜底。本版参照 **叠号**（`ldjx7/multi-agent-account-manager`）的做法，
在每次保活时额外 `POST https://muse.ai/api/auth/check`：

- 该接口的 `Set-Cookie` 会轮换 **`hatch_sess`（+30 天）** 与 **`hatch_gw`（+1 年）**
- 15 分钟一次，等于把主登录 cookie 的有效期**滚动续期**，长期不过期，**不需要重新登录**
- One-Tap 降为兜底：`hatch_sess` 已到期时才走免密重登
- 请求头必须带浏览器指纹（`Origin` / `Referer` / `sec-ch-ua` / `sec-fetch-*`），否则返回 403
- 失败只记录、不中断保活（`/api/session` 已确认会话有效）

代码：`engine.py` 的 `_auth_check_renew()`，接在 `renew_session_http()` 内。

### 3. 首字提速：热页面跨请求复用 + 续期节流

上游每次 chat 请求结束都会 `close_current_page()` 销毁浏览器上下文，下一次要重新冷加载整个
muse.ai 页面（201 个资源 / 3.7MB，本机链路约 0.5MB/s → ~12–14s）。本版做了三处提速：

- **热页面复用**：chat 成功后 `park_current_page()` 把页面连同浏览器上下文（cookie、内存缓存、
  WebSocket）按账号暂存（每账号 1 个，TTL 15 分钟），下一次同账号 chat 在 `ensure_page(adopt_parked=True)`
  时直接接回，跳过整页冷加载 → 首字 ~1.5–3s；quota / 生图 / 生视频仍用全新上下文，不吃热页
- **`MUSE2API_FIRST_NAV_WAIT`**：默认 12s 比实际整页加载（~14s）短，会误判超时重发 `Page.navigate`
  让耗时翻倍；本机 `.env` 设为 `25`
- **续期节流**：`ensure_page` 的 10 分钟续期节流同时参考 store 的 `last_keepalive` / `synced_at`
  （`engine.account_state_reader`），保活刚续过就不再重复续（省 ~9s）

另外：fork 本地领先上游时更新检查不再误报「有更新」（`local_ahead`）；管理面板去掉了
「请手动升级浏览器插件至 1.0.3」的提示条。

## 功能概览

- **OpenAI 兼容接口**：`POST /v1/chat/completions`、`POST /v1/images/generations`、
  `POST /v1/videos`、`GET /v1/videos/{task_id}`、`GET /v1/models`、`POST /v1/responses`
  （另含 `GET /v1/media/{name}`、`/v1/images/edits` 等）
- **模型**：`muse-spark`（文本/代码）、`muse-image` / `muse-image-2.0`（生图）、
  `muse-video` / `muse-video-2.0`（生视频）；下游按 OpenAI / Anthropic 习惯传的模型名会映射到真实能力
- **多账号池**：轮转、额度查询、每账号独立代理（HTTP / SOCKS5）
- **双层保活**：`/api/session` 续 `hatch_vml` 48h + `/api/auth/check` 滚动续期 + One-Tap 兜底 + VM 唤醒
- **管理面板**：`/admin` 导入账号、看额度、看任务与媒体、调接口、改配置
- **导号工具**：`extension/`（Chrome 扩展 1.0.3）、`tools/muse2api_cookie_importer.user.js`（油猴脚本）

## 部署（macOS）

```bash
git clone https://github.com/<你的账号>/muse2api.git
cd muse2api

# 1) 虚拟环境与依赖（Python 3.10+）
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 2) 生成配置
cp .env.example .env
#   必填 MUSE2API_KEY：m2a_ 开头的鉴权密钥；留空则首次启动自动生成
#   本地部署建议 MUSE2API_HOST=127.0.0.1（只监听本机，管理接口不对外）

# 3) 启动
.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 18610
```

**常驻（开机自启）**：用 LaunchAgent，ProgramArguments 指向 `.venv/bin/python -m uvicorn app:app
--host 127.0.0.1 --port 18610`，WorkingDirectory 为项目目录，环境变量 `MUSE2API_HOME` 指向项目目录，
`RunAtLoad + KeepAlive`，日志重定向到 `~/Library/Logs/muse2api.log`。

**浏览器**：默认自动探测 Chrome/Chromium；也可在 `.env` 里用 `MUSE2API_CHROMIUM` 指定路径。

## 接入 Magpie

```bash
/Applications/magpie.app/Contents/MacOS/magpie provider add muse2api \
  name="Muse2API" url=http://127.0.0.1:18610/v1 key=<.env 里的 MUSE2API_KEY>
```

Magpie 会自动拉取 `/v1/models`，之后即可在供应商里选 `muse2api/muse-spark` 等模型。

### 账号额度插件（`magpie-plugin/`）

`magpie-plugin/` 是一个 Magpie 供应商插件（provider `muse2api-account`，显示名「Muse2API 账号」），
把 muse2api 账号池里**每个账号**的额度显示到 Magpie 的用量页（每账号一张卡：周额度 + 额外额度）：

```bash
magpie plugin add /path/to/muse2api/magpie-plugin
magpie plugin login muse2api-account    # 账号池里每个账号登一次：服务地址 + 管理密钥 + 账号名
```

数据来自 `GET /admin/accounts` 的 `quota`（`weekly_used_pct` 与 `raw` 原文里的周限额重置时间 / 额外额度）。
模型推理仍走上面的 `muse2api` 供应商，这个插件只补账号额度卡。

## 导入账号 Cookie

打开 `http://127.0.0.1:18610/admin`（密钥已在 `.env`，面板会自动读取），在「账号池 → 添加账号」粘贴：

- **Cookie 字符串**：`hatch_sess=...; hatch_vml=...`（必要项 `hatch_sess`，`hatch_vml` 可选）
- **批量**：每行一个账号，`标签 | cookie串`
- **JSON 数组**：直接粘贴 Cookie-Editor / EditThisCookie 的导出，会自动只取 muse.ai 域的 cookie

更省事的方式是在登录好 muse.ai 的浏览器里用 `extension/` 里的扩展一键上传，或用油猴脚本。

## 保活机制

| 接口 | 续期对象 | 周期 |
| --- | --- | --- |
| `POST /api/auth/check` | `hatch_sess` 30 天、`hatch_gw` 1 年 | 每 15 分钟（滚动续期） |
| `GET /api/session` | `hatch_vml` 48 小时 | 每 15 分钟 |
| One-Tap 免密协议 | `hatch_sess` 30 天、`__Host-hatch_one_tap` 90 天 | `hatch_sess` 进入 15 天窗口或 401 时兜底 |
| `/api/hatch/vm/wake` | 工作区 VM | 保活时按需唤醒 |

## 配置（.env 常用项）

| 变量 | 说明 |
| --- | --- |
| `MUSE2API_KEY` | 管理 / API 鉴权密钥，`m2a_` 开头；留空自动生成 |
| `MUSE2API_HOST` / `MUSE2API_PORT` | 监听地址与端口（默认 `127.0.0.1` / `18610`） |
| `MUSE2API_CDP_PORT` | 浏览器 CDP 调试端口（默认 `19210`） |
| `MUSE2API_CHROMIUM` | Chromium / Chrome 可执行文件路径 |
| `MUSE2API_FIRST_NAV_WAIT` | 首轮导航就绪等待秒数（默认 12；链路慢建议 25） |
| `MUSE2API_CONCURRENCY` | 最大并发生成任务数 |
| `MUSE2API_PUBLIC_BASE` | 对外访问地址（生成结果 `url` 用；本机部署留空） |

## 目录结构

```
app.py         FastAPI 路由、管理接口、账号池与 cookie 解析
engine.py      浏览器驱动、生成流程、保活续期（含 auth/check 滚动续期）
store.py       账号/任务持久化
proxy.py       账号代理（HTTP / SOCKS5）
config.py      配置解析
admin.html     管理面板（由 web/ 构建：tools/build_admin.py）
web/           管理面板源文件（partials / js / i18n）
extension/     Chrome 扩展（导号）
tools/         构建脚本与油猴脚本
tests/         离线回归测试（python tests/<name>.py 逐个运行）
```

## 上游与许可

- 上游：[czg86389-hub/muse2api](https://github.com/czg86389-hub/muse2api)（MIT）
- 保活思路参考：[ldjx7/multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager)（叠号）
- 本仓库遵循上游 **MIT License**，见 [LICENSE](./LICENSE)
