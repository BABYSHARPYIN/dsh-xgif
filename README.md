# X GIF

把 X（Twitter）贴子里的 GIF 存成本地 `.gif` 文件 —— 一个 DeepSeek Harness 插件。

X 上的 GIF 其实是贴子里的小影片，网页上右键存下来的往往是 mp4 或者一张静态截图。这个插件把贴子地址收进来，把里面每一张 GIF 都以真正的 GIF89a 文件放到本地，并且让你事后找得回去。

```
侧边栏  →  X GIF
```

## 功能

**下载**：贴一条 X 贴子地址，按「读一下」列出这条贴里的全部 GIF —— 封面、编号、尺寸。按「下载全部」一次存完，或者鼠标移到某一格上按「下载这张」只取那一张。

**已下载**：已经存下来的贴子按 **今天 / 昨天 / 最近 7 天 / 更早** 分组，最新的排最上面，每行显示张数、总大小和相对时间。点任意一行、或者行尾的「在访达中显示」，直接在 Finder 里定位到那个文件夹。

**也能直接说**：装好之后会话里多了两个工具，不必开面板。

```
把这个帖子的 gif 存下来 https://x.com/someone/status/2130580636994064442
这个帖子第 3 张帮我存一下 <地址>
只看一下这个帖子有几张 gif <地址>
```

## 地址写法

| 地址 | 行为 |
| --- | --- |
| `https://x.com/someone/status/1234567890` | 下这条贴子里的全部 GIF |
| `https://x.com/someone/status/1234567890/video/2` | 只下第 2 张 |
| `https://x.com/someone/status/1234567890/video/99` | 明说「只有 N 张」，不偷偷改成全下 |

`twitter.com`、不带协议的 `x.com/...`、带 `?s=20` 或尾部斜杠都认；连着一句说明文字一起粘进来也能从中认出地址。

`/video/N` 的编号从 **1** 开始，和 X 地址里的编号对齐。

## 存到哪

```
~/Downloads/x-gifs/<贴子ID>/<作者>_<序号>_<宽x高>.gif
```

```
~/Downloads/x-gifs/2130580636994064442/liamAlpha_cn_01_330x330.gif
~/Downloads/x-gifs/2130580636994064442/liamAlpha_cn_02_330x330.gif
```

- 按 **贴子 ID** 分目录：ID 唯一，改昵称不会散成两处。
- 文件名带作者和尺寸，按宽度自己就能挑。
- **重复下载不覆盖**：同一个贴子下第二次会存成 `..._01_330x330-2.gif`，不会把你手上那份（也许修剪过、也许已经拿去用了）悄悄换掉。
- 换位置：设环境变量 `XGIF_DOWNLOAD_DIR`。

## 安装

```bash
# 从本地目录装（开发时用这个）
dsh plugin install dsh-xgif --from /path/to/dsh-xgif
```

或者作为 bundle 装进 profile：

```bash
cd ~/.dsh/profiles/<profile>
pnpm add link:/path/to/dsh-xgif
```

然后在插件的启用列表里打开 `dsh-xgif`。

依赖只有 Node 内置模块和 React（由宿主的模块表提供），不需要 ffmpeg，不需要 API key，不需要登录 X。

## 它是怎么取到东西的

X 官方接口要登录、要 cookie、还有频率限制，不该拿用户的账号去碰。所以走公开镜像：

1. **`api.fxtwitter.com/<作者>/status/<ID>`** —— 取元数据：每张 GIF 的媒体 ID、尺寸、缩略图、原始 mp4 地址。
2. **`gif.fxtwitter.com/tweet_video/<媒体ID>.gif`** —— 取已经转码好的 **GIF89a**。

第 2 步是服务端转好的真 GIF，所以本机**不需要 ffmpeg**。缩略图先直连 `pbs.twimg.com`，不通就退到 `wsrv.nl` 的图片代理（它只适合取封面 —— 对 mp4 会直接拒绝）。

> 在部分网络环境下 `x.com`、`pbs.twimg.com`、`video.twimg.com` 的 443 端口会在 TCP 层被 reset。上面这条链路是那种环境里实测唯一能通的组合；能直连的时候也照样工作，只是少绕一跳。

## 结构

| 文件 | 干什么 |
| --- | --- |
| `xgif.mjs` | 取数核心：地址解析、元数据、GIF 下载、文件名规则。Host 与工具共用。 |
| `index.js` | Host 半端：五个 HTTP 路由 + 挂工具。 |
| `tools/tools.js` | agent 工具 `xgif_list` / `xgif_download`。 |
| `client/client.js` | 浏览器半端：侧边栏入口 + 面板。 |
| `locale/*.json` | 插件市场里显示的标题、说明与详情页。 |

### 五个路由

| 路由 | 方法 | 干什么 |
| --- | --- | --- |
| `/dsh-xgif/list?url=` | GET | 解析贴子地址，返回 GIF 列表（缩略图走本机代理） |
| `/dsh-xgif/thumb?url=` | GET | 代取缩略图（面板直连不了 twimg） |
| `/dsh-xgif/save` | POST | 下载并存盘，体是 `{ url, label }` |
| `/dsh-xgif/recent` | GET | 已下载的贴子目录，按时间倒序 |
| `/dsh-xgif/open` | POST | 在访达里打开某个目录，体是 `{ dir, file? }` |

面板只是个壳：它调这五个路由，自己不碰网络、不碰文件系统。所以面板里没有一条路径能绕过域名白名单，也没有一条路径能决定写到哪里。

## 安全边界

下载地址来自远端 JSON，所以全程按不可信数据处理：

- 媒体 ID 只认 `[A-Za-z0-9_-]`，从 `tweet_video/<id>.mp4` 里抠出来再用。
- 下载前校验目标 URL：必须 `https`、必须 `gif.fxtwitter.com`、路径必须 `/tweet_video/<id>.gif`。别的一律拒绝。
- 落盘前校验魔数必须是 `GIF8` —— 不是 GIF 的内容不会被写进磁盘。
- 文件名剔掉作者名里除 `[A-Za-z0-9_-]` 之外的字符，不可能借 `..` 或 `/` 跳出目录。
- `/dsh-xgif/open` 只接受 `realpath` 之后确实落在 `<根>/x-gifs` 下面的路径 —— 面板列出去的路径也不无条件相信。
- 五个路由都挡跨站请求（`Origin` / `Sec-Fetch-Site`），写入类的还要求 `application/json`：任何网页都不能让本机往 `~/Downloads` 写东西，也不能让它弹 Finder。
- 打开文件管理器时参数走数组、不拼 shell，路径里有什么字符都不会变成命令。

## 限制

- **只处理 GIF**。贴子里的普通视频（`type: video`）跳过 —— 那是 mp4，要变真 GIF 得本地转码，而且通常更大。这类贴子会明说「这条贴子里只有视频，没有 GIF」。
- 单张上限 10 MB，元数据上限 2 MB，单张下载超时 60 秒，元数据超时 20 秒。
- 同一时刻只跑一批下载，并发会回 409，免得几张大文件一起堆内存。
- 缩略图缓存 6 小时、最多 120 张，只为同一屏里重复渲染省一次请求。

## 自检

```bash
node tools/test-xgif.mjs           # 26 项：地址解析、文件名、真联网取列表、白名单、真下载
node tools/test-routes.mjs         # 57 项：五个路由端到端，含跨站拦截、重名不覆盖、越界编号、路径逃逸
node tools/test-client-render.mjs  # 48 项：面板渲染、分区切换、按钮行为、排序与分组、封面失败降级
```

前两个会真联网、真写盘（写到临时目录，跑完自删）。三个都不需要浏览器 ——

Web GUI 对外部客户端回 401，面板的 DOM 不可能从 HTTP 那边核对，所以用一套极小的 hooks 运行时把真 bundle 跑起来验。**渲染后的实际视觉效果未经浏览器确认**，只验证了结构、状态流转与请求形状。

## 许可

MIT
