/**
 * X GIF 转本地 GIF —— Host 半端。
 *
 * 职责：把 x.com 贴子地址变成盘上的 .gif 文件，并把已经存下来的那些列出来。
 *   - GET  /dsh-xgif/list?url=<贴子地址>   列出这条贴的全部 gif（含缩略图地址）
 *   - GET  /dsh-xgif/thumb?url=<gif地址>   把缩略图转给面板（面板直连不了 twimg）
 *   - POST /dsh-xgif/save                  下载并存盘，返回每个文件的路径
 *   - GET  /dsh-xgif/recent                已经存下来的贴子目录，按时间倒序
 *   - POST /dsh-xgif/open                  在访达里打开某个目录（或定位某个文件）
 *
 * 面板只是个壳：它调这些路由，自己不碰网络、不碰文件系统。
 */
import { mkdir, writeFile, readdir, stat, realpath, readFile, unlink, rename, copyFile, rmdir, open } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, sep, dirname, basename } from 'node:path'
import {
  findPostUrl, listMedia, mediaAvailability,
  downloadDirFor, fileNameFor, uniquePathFor, MAX_GIF_BYTES, KIND_INFO,
} from './xgif.mjs'
import { runDownloadJob, newProgress, concurrencyLimit } from './job.mjs'
import { copyFileToPasteboard } from './clipboard.mjs'
import { registerTools } from './tools/tools.js'

export const name = 'dsh-xgif'
export const inject = ['webServer', 'tools']

/** 面板与 Host 之间的五个路由。 */
const ROUTE_LIST = '/dsh-xgif/list'
const ROUTE_THUMB = '/dsh-xgif/thumb'
const ROUTE_SAVE = '/dsh-xgif/save'
const ROUTE_RECENT = '/dsh-xgif/recent'
const ROUTE_OPEN = '/dsh-xgif/open'
const ROUTE_PROGRESS = '/dsh-xgif/progress'
const ROUTE_FILE = '/dsh-xgif/file'
const ROUTE_FILES = '/dsh-xgif/files'

/** 下载都收在这一层下面，`<根>/x-gifs/<贴子ID>/`。 */
const SUBDIR = 'x-gifs'
/** 最近下载列表最多回这么多条，够翻就行，不必把整盘扫穿。 */
const RECENT_LIMIT = 60

/** 缩略图缓存：同一张图的封面在面板里会渲染很多次。 */
const THUMB_TTL_MS = 6 * 60 * 60 * 1000
const THUMB_MAX_ENTRIES = 120
// wsrv.nl 不在这个集合里：放进来的话，任何人就能拿这个路由当通用图片代理。
// 它只在 fetchThumb 内部作为兜底被拼出来。
// 图片直链也在 pbs 上，缩略图与图片本体走同一个代理口。
const THUMB_HOSTS = new Set(['pbs.twimg.com', 'video.twimg.com'])

const state = {
  thumbs: new Map(),
  /** 当前下载任务；`null` 表示没有在跑。 */
  job: null,
  /** 任务序号，面板用它判断自己轮询的是不是同一批。 */
  jobSeq: 0,
}

function textOf (value) {
  return typeof value === 'string' ? value : ''
}

function sendJson (response, status, body) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

/**
 * 拒掉别处发来的请求。
 *
 * 这两个路由会写文件，所以跟插件市场的安装口一样必须挡住跨站请求：
 * 任何一个网页都不该能让本机把任意内容存进 ~/Downloads。
 */
function foreignCaller (request) {
  const origin = textOf(request.headers.origin)
  if (origin !== '') {
    let host = ''
    try { host = new URL(origin).host } catch (e) { return 'Origin ' + origin }
    const self = textOf(request.headers.host)
    if (host !== self) return 'Origin ' + host + ' 与本机 ' + self + ' 不符'
  }
  const site = textOf(request.headers['sec-fetch-site'])
  if (site !== '' && site !== 'same-origin' && site !== 'none') return 'Sec-Fetch-Site ' + site
  return ''
}

function queryOf (request) {
  try {
    return new URL(request.url, 'http://localhost').searchParams
  } catch (e) {
    return null
  }
}

/**
 * 存盘根目录：`~/Downloads`，可用 XGIF_DOWNLOAD_DIR 覆盖（测试与偏好都靠它）。
 */
function downloadRoot () {
  const override = textOf(process.env.XGIF_DOWNLOAD_DIR)
  if (override !== '') return override
  return join(homedir(), 'Downloads')
}

/** 所有下载落在这一个目录下。 */
function libraryDir () {
  return join(downloadRoot(), SUBDIR)
}

/**
 * 把用户给的路径收进库目录里。
 *
 * 面板只会传回我们自己列出去的路径，但仍然核一遍：`realpath` 之后再确认它确实
 * 在 `<根>/x-gifs` 下面，别让一个拼出来的路径把访达带到别处去。
 */
async function insideLibrary (target) {
  if (target === '') return ''
  let real
  let realRoot
  try {
    real = await realpath(target)
    realRoot = await realpath(libraryDir())
  } catch (e) {
    return ''
  }
  if (real === realRoot) return real
  return real.startsWith(realRoot + sep) ? real : ''
}

/**
 * 在系统文件管理器里打开。
 *
 * macOS 用 `open`，Windows 用 `explorer`，Linux 用 `xdg-open`。参数走数组不拼
 * shell，路径里有什么字符都不会变成命令。
 *
 * `XGIF_NO_OPEN=1` 时只返回要打开的路径而不真的弹窗 —— 自检靠它，免得跑测试
 * 的时候在用户屏幕上堆一串访达窗口。
 */
function openInFileManager (target) {
  if (textOf(process.env.XGIF_NO_OPEN) !== '') return false
  const platform = process.platform
  const argv = platform === 'darwin'
    ? ['open', [target]]
    : platform === 'win32'
      ? ['explorer', [target]]
      : ['xdg-open', [target]]
  const child = spawn(argv[0], argv[1], { detached: true, stdio: 'ignore' })
  child.unref()
  return true
}

/**
 * 列出已下载的贴子目录，最新的在前。
 *
 * 排序用目录的 mtime 而不是名字：目录名是贴子 ID，按名字排等于按 ID 排，
 * 跟「刚下的」没有任何关系。mtime 会被往里写文件顶起来，正好是我们要的。
 */
/** 库里认的媒体扩展名。`.part` 是没下完的，不算成品。 */
const MEDIA_EXT = /\.(gif|jpe?g|png|webp|mp4|mov|m4v)$/i

function kindOfName (name) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.gif')) return 'gif'
  if (lower.endsWith('.mp4') || lower.endsWith('.mov') || lower.endsWith('.m4v')) return 'video'
  return 'photo'
}

async function listRecent () {
  const root = libraryDir()
  let names
  try {
    names = await readdir(root)
  } catch (e) {
    // 还没下过任何东西：空目录不算错误。
    return { ok: true, root, items: [], missing: true }
  }
  const items = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const full = join(root, name)
    let info
    try { info = await stat(full) } catch (e) { continue }
    if (info.isDirectory() !== true) continue
    let files = []
    try {
      const got = await readdir(full)
      for (const f of got) {
        if (f.startsWith('.') || !MEDIA_EXT.test(f)) continue
        let size = 0
        let at = info.mtimeMs
        try {
          const st = await stat(join(full, f))
          size = st.size
          at = st.mtimeMs
        } catch (e) { /* 单个文件读不到就按目录时间算 */ }
        files.push({ name: f, kind: kindOfName(f), size, at })
      }
    } catch (e) { continue }
    if (files.length === 0) continue
    files.sort((a, b) => b.at - a.at)
    const newest = Math.max(info.mtimeMs, ...files.map((f) => f.at))
    items.push({
      dir: full,
      postId: name,
      count: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      at: newest,
      // 面板用这些画列表、缩略图和预览，不必再问一次磁盘。
      files: files.map((f) => ({
        name: f.name,
        kind: f.kind,
        size: f.size,
        at: f.at,
        url: ROUTE_FILE + '?dir=' + encodeURIComponent(full) + '&name=' + encodeURIComponent(f.name),
      })),
    })
  }
  items.sort((a, b) => b.at - a.at)
  return { ok: true, root, items: items.slice(0, RECENT_LIMIT), missing: false }
}

async function doList (request, response) {
  const params = queryOf(request)
  if (params === null) {
    sendJson(response, 400, { ok: false, message: '地址无法解析' })
    return
  }
  const raw = textOf(params.get('url'))
  if (raw === '') {
    sendJson(response, 400, { ok: false, message: '请贴上一条 x.com 贴子地址' })
    return
  }
  const post = findPostUrl(raw)
  if (post === null) {
    // 把用户粘的东西回显一部分，方便他自己看出哪里不对。
    sendJson(response, 400, {
      ok: false,
      message: '这不像 x.com 的贴子地址（需要形如 https://x.com/某人/status/数字）',
      got: raw.slice(0, 120),
    })
    return
  }
  const result = await listMedia(post)
  if (result.ok !== true) {
    sendJson(response, 502, { ok: false, message: result.message || '取贴子信息失败' })
    return
  }
  // 视频要经代理，没代理时提前说清楚，而不是让用户点了下载才失败。
  const video = await mediaAvailability('video')
  sendJson(response, 200, {
    ok: true,
    post: result.post,
    items: result.items.map((it) => ({
      index: it.index,
      id: it.id,
      kind: it.kind,
      ext: it.ext,
      width: it.width,
      height: it.height,
      url: it.url,
      // 缩略图走本机代理，面板直连不了 pbs.twimg.com。
      thumb: it.thumb === '' ? '' : ROUTE_THUMB + '?url=' + encodeURIComponent(it.thumb),
    })),
    // 兼容旧字段名，免得面板与工具都改一遍。
    gifs: result.items.map((it) => ({
      index: it.index,
      id: it.id,
      kind: it.kind,
      ext: it.ext,
      width: it.width,
      height: it.height,
      url: it.url,
      thumb: it.thumb === '' ? '' : ROUTE_THUMB + '?url=' + encodeURIComponent(it.thumb),
    })),
    note: result.note || '',
    video,
    // 面板据此显示"会存到哪"，省得用户下完了再去找。
    dir: downloadDirFor(downloadRoot(), result.post),
  })
}

/**
 * 取一张缩略图。
 *
 * 先直连 pbs.twimg.com；连不上（这台机器上 443 直接被 reset）就走 wsrv.nl 的
 * 图片代理 —— 它只做图片缩放，对 jpg 是通的（对 mp4 会拒绝，所以只拿它取封面）。
 * 两条路都失败时返回空封面，面板退成文字格子，不会留一个破图。
 */
async function fetchThumb (url) {
  const now = Date.now()
  const hit = state.thumbs.get(url)
  if (hit !== undefined && now - hit.at < THUMB_TTL_MS) return hit
  let parsed
  try { parsed = new URL(url) } catch (e) { return { ok: false, why: 'bad-url' } }
  if (parsed.protocol !== 'https:' || !THUMB_HOSTS.has(parsed.host)) return { ok: false, why: 'host-not-allowed' }

  const direct = await fetchImage(parsed.toString(), 40000)
  if (direct.ok === true) return remember(url, direct)
  const proxied = await fetchImage('https://wsrv.nl/?url=' + encodeURIComponent(parsed.toString()) + '&w=400', 40000)
  if (proxied.ok === true) return remember(url, proxied)
  return { ok: false, why: direct.why + ' / proxy ' + proxied.why }
}

function remember (url, image) {
  const entry = { ok: true, buffer: image.buffer, type: image.type, at: Date.now() }
  state.thumbs.set(url, entry)
  // 只留最近的若干张，免得长时间开着面板把内存堆起来。
  if (state.thumbs.size > THUMB_MAX_ENTRIES) {
    const oldest = state.thumbs.keys().next()
    if (!oldest.done) state.thumbs.delete(oldest.value)
  }
  return entry
}

async function fetchImage (url, timeoutMs) {
  try {
    const res = await globalThis.fetch(url, {
      headers: { accept: 'image/*', 'user-agent': 'dsh-xgif/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    })
    if (!res.ok) return { ok: false, why: 'HTTP ' + String(res.status) }
    const type = textOf(res.headers.get('content-type')).split(';')[0].trim().toLowerCase()
    if (type.indexOf('image/') !== 0) return { ok: false, why: 'not-image' }
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length === 0 || buffer.length > 4 * 1024 * 1024) return { ok: false, why: 'bad-size' }
    return { ok: true, buffer, type }
  } catch (e) {
    const code = e && e.name === 'TimeoutError' ? 'timeout' : String((e && e.cause && e.cause.code) || (e && e.message) || e)
    return { ok: false, why: code }
  }
}

async function doThumb (request, response) {
  const params = queryOf(request)
  const raw = params === null ? '' : textOf(params.get('url'))
  if (raw === '') {
    sendJson(response, 400, { ok: false, message: '缺少 url' })
    return
  }
  const got = await fetchThumb(raw)
  if (got.ok !== true) {
    sendJson(response, 502, { ok: false, message: '缩略图取不到：' + String(got.why) })
    return
  }
  response.writeHead(200, {
    'content-type': got.type,
    'content-length': got.buffer.length,
    'cache-control': 'private, max-age=3600',
  })
  response.end(got.buffer)
}

/**
 * 下载并存盘。
 *
 * 请求体：`{ url, label, indexes }`。
 *   - `indexes` 给了就只下这几项（多选），优先于 label；
 *   - 否则 `label`（地址尾部的 `/video/2`）只下那一项；
 *   - 两者都没有就下全部。
 *
 * 编号越界会明说，不会偷偷改成"全下" —— 用户明确点了第 9 项却收到 5 个文件，
 * 那种"聪明"比报错更糟。
 */
async function doSave (request, response, rawBody) {
  let body = {}
  try { body = rawBody === '' ? {} : JSON.parse(rawBody) } catch (e) { body = {} }
  const post = findPostUrl(textOf(body.url))
  if (post === null) {
    sendJson(response, 400, { ok: false, message: '这不像 x.com 的贴子地址' })
    return
  }
  if (state.job !== null && state.job.progress.finished !== true) {
    sendJson(response, 409, {
      ok: false,
      message: '上一批还在下载，等一下再试',
      jobId: state.job.id,
    })
    return
  }

  const listed = await listMedia(post)
  if (listed.ok !== true) {
    sendJson(response, 502, { ok: false, message: listed.message || '取贴子信息失败' })
    return
  }
  if (listed.items.length === 0) {
    sendJson(response, 404, { ok: false, message: listed.note || '这条贴子里没有可下载的媒体' })
    return
  }

  // 优先级：明确要全部 > 多选 > 地址里的编号 > 全部。
  //
  // `all` 是面板「下载全部」发的显式信号：地址里带 /video/2 时那个 2 只是
  // 用户当初复制来的尾巴，不该让「下载全部」变成「只下第 2 项」。
  const wantsAll = body.all === true
  const rawIndexes = Array.isArray(body.indexes) ? body.indexes : []
  const wantIndexes = rawIndexes
    .map((n) => Number(n))
    .filter((n) => isFinite(n) && n > 0)
  const label = wantsAll ? '' : (textOf(body.label) !== '' ? textOf(body.label) : post.label)

  let wanted = listed.items
  if (wantsAll) {
    wanted = listed.items
  } else if (wantIndexes.length > 0) {
    wanted = listed.items.filter((it) => wantIndexes.includes(it.index))
    if (wanted.length === 0) {
      sendJson(response, 404, {
        ok: false,
        message: '这条贴子里没有第 ' + wantIndexes.join('、') + ' 项（共 ' + String(listed.items.length) + ' 项）',
      })
      return
    }
  } else if (label !== '') {
    const n = Number(label)
    const picked = listed.items.filter((it) => it.index === n)
    if (picked.length === 0) {
      sendJson(response, 404, {
        ok: false,
        message: '这条贴子只有 ' + String(listed.items.length) + ' 项，没有第 ' + String(label) + ' 项',
      })
      return
    }
    wanted = picked
  }

  const dir = downloadDirFor(downloadRoot(), listed.post)
  state.jobSeq += 1
  const job = {
    id: state.jobSeq,
    post: listed.post,
    dir,
    progress: newProgress(wanted),
  }
  state.job = job

  // 立刻回一句「开始了」，下载在后台跑。
  //
  // 之前是同步等全部下完才回响应：面板会卡住，切到别的 tab 再回来更是什么都
  // 看不到 —— 因为状态全在那一次请求的闭包里。现在状态挂在 Host 上，面板
  // 只管轮询 /progress，切走再回来接着看就行。
  sendJson(response, 202, {
    ok: true,
    started: true,
    jobId: job.id,
    total: job.progress.total,
    dir,
    post: listed.post,
    concurrency: concurrencyLimit(),
  })

  // 不 await：请求已经回过了，这批活自己跑完。
  runDownloadJob(
    { items: wanted, dir, post: listed.post, concurrency: concurrencyLimit() },
    job.progress,
  ).catch((e) => {
    job.progress.finished = true
    job.progress.finishedAt = Date.now()
    job.progress.message = '下载失败：' + String((e && e.message) || e)
  })
}

/**
 * 下载进度。
 *
 * 面板在下载期间每隔几百毫秒问一次，切走再回来时第一次问就把整个状态拿回来 ——
 * 这就是「切 tab 不丢状态」的实现方式：状态在 Host 上，不在某个组件的闭包里。
 */
async function doProgress (request, response) {
  const params = queryOf(request)
  const wantId = params === null ? '' : textOf(params.get('job'))
  const job = state.job
  if (job === null) {
    sendJson(response, 200, { ok: true, job: null, finished: true })
    return
  }
  if (wantId !== '' && String(job.id) !== wantId) {
    // 面板问的是旧任务：告诉它那一批已经不存在了，别拿错状态。
    sendJson(response, 200, { ok: true, job: String(job.id), stale: true, finished: true })
    return
  }
  const p = job.progress
  sendJson(response, 200, {
    ok: true,
    job: String(job.id),
    dir: job.dir,
    post: job.post,
    total: p.total,
    done: p.done,
    failed: p.failed,
    running: p.running,
    bytesDone: p.bytesDone,
    finished: p.finished === true,
    message: p.message || '',
    startedAt: p.startedAt,
    finishedAt: p.finishedAt || 0,
    items: p.items.map((row) => ({
      index: row.index,
      kind: row.kind,
      status: row.status,
      bytes: row.bytes || 0,
      got: row.got || 0,
      total: row.total || 0,
      resumed: row.resumed === true,
      path: row.path || '',
      message: row.message || '',
    })),
  })
}

/** 从查询串里取出库内一个文件的绝对路径；越界或不存在都返回空串。 */
async function fileInLibrary (dir, name) {
  if (dir === '' || name === '') return ''
  if (/[/\\]/.test(name) || name.startsWith('.')) return ''
  if (!MEDIA_EXT.test(name)) return ''
  const safeDir = await insideLibrary(dir)
  if (safeDir === '') return ''
  const full = join(safeDir, name)
  const safeFile = await insideLibrary(full)
  return safeFile
}

const MIME = {
  gif: 'image/gif',
  photo: 'application/octet-stream',
  video: 'video/mp4',
}

/**
 * 把库里的一个文件读出去。
 *
 * 面板用它同时做三件事：格子里的缩略图、点开的预览、以及「复制到剪贴板」——
 * 最后一件要求浏览器能拿到原始字节，所以在同源下直接给 buffer。
 *
 * 支持 Range：视频预览要靠它拖动进度。
 */
async function doFile (request, response) {
  const params = queryOf(request)
  if (params === null) {
    sendJson(response, 400, { ok: false, message: '地址无法解析' })
    return
  }
  const full = await fileInLibrary(textOf(params.get('dir')), textOf(params.get('name')))
  if (full === '') {
    sendJson(response, 404, { ok: false, message: '没有这个文件，或不在下载目录里' })
    return
  }
  let info
  try { info = await stat(full) } catch (e) {
    sendJson(response, 404, { ok: false, message: '文件不见了' })
    return
  }
  const name = full.slice(full.lastIndexOf(sep) + 1)
  const kind = kindOfName(name)
  const ext = name.toLowerCase().slice(name.lastIndexOf('.') + 1)
  const type = kind === 'photo'
    ? (ext === 'png' ? 'image/png' : (ext === 'webp' ? 'image/webp' : 'image/jpeg'))
    : (kind === 'gif' ? 'image/gif' : MIME.video)

  // Range：视频要在面板里拖进度条，就得让浏览器能分段取。
  const range = textOf(request.headers.range)
  if (range !== '') {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (m !== null) {
      const start = m[1] === '' ? 0 : Number(m[1])
      const end = m[2] === '' ? info.size - 1 : Math.min(Number(m[2]), info.size - 1)
      if (start > end || start >= info.size) {
        response.writeHead(416, { 'content-range': 'bytes */' + String(info.size) })
        response.end()
        return
      }
      const length = end - start + 1
      response.writeHead(206, {
        'content-type': type,
        'content-length': length,
        'content-range': 'bytes ' + String(start) + '-' + String(end) + '/' + String(info.size),
        'accept-ranges': 'bytes',
        'cache-control': 'private, max-age=60',
      })
      if (request.method === 'HEAD') { response.end(); return }
      const buf = Buffer.alloc(length)
      const handle = await open(full, 'r')
      try {
        await handle.read(buf, 0, length, start)
      } finally {
        await handle.close()
      }
      response.end(buf)
      return
    }
  }

  response.writeHead(200, {
    'content-type': type,
    'content-length': info.size,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=60',
  })
  if (request.method === 'HEAD') { response.end(); return }
  const buffer = await readFile(full)
  response.end(buffer)
}

/**
 * 库内的增删改。
 *
 * 面板里就能改名、复制、删除，不必跳去访达 —— 只有「想用别的程序打开」才需要
 * 外面的文件管理器。所有路径都过 `insideLibrary`，改名也只能在同一个目录里。
 */
async function doFiles (request, response, rawBody) {
  let body = {}
  try { body = rawBody === '' ? {} : JSON.parse(rawBody) } catch (e) { body = {} }
  const action = textOf(body.action)
  const dir = textOf(body.dir)
  const name = textOf(body.name)
  const safeDir = await insideLibrary(dir)
  if (safeDir === '') {
    sendJson(response, 403, { ok: false, message: '不在下载目录里' })
    return
  }

  if (action === 'delete-file') {
    const full = await fileInLibrary(safeDir, name)
    if (full === '') { sendJson(response, 404, { ok: false, message: '没有这个文件' }); return }
    try { await unlink(full) } catch (e) {
      sendJson(response, 500, { ok: false, message: '删不掉：' + String((e && e.message) || e) })
      return
    }
    sendJson(response, 200, { ok: true, deleted: full })
    return
  }

  if (action === 'delete-dir') {
    // Only direct numeric post folders, never the library root or arbitrary subfolders.
    const root = await realpath(libraryDir())
    if (dirname(safeDir) !== root || !/^\d+$/.test(basename(safeDir))) {
      sendJson(response, 403, { ok: false, message: '只能删除库内的贴子 ID 目录 / Only post folders can be deleted' })
      return
    }
    let names = []
    try { names = await readdir(safeDir) } catch (e) {
      sendJson(response, 500, { ok: false, message: '读不到目录' })
      return
    }
    let removed = 0
    let failed = 0
    for (const f of names) {
      if (!MEDIA_EXT.test(f)) continue
      try { await unlink(join(safeDir, f)); removed += 1 } catch (e) { failed += 1 }
    }
    if (failed > 0) {
      sendJson(response, 500, { ok: false, removed, failed, message: '已删除 / Deleted: ' + removed + '；未能删除 / Failed: ' + failed })
      return
    }
    try { await rmdir(safeDir) } catch (e) { /* Non-media files are retained. */ }
    sendJson(response, 200, { ok: true, removed })
    return
  }

  if (action === 'rename') {
    const full = await fileInLibrary(safeDir, name)
    if (full === '') { sendJson(response, 404, { ok: false, message: '没有这个文件' }); return }
    const nextRaw = textOf(body.to)
    if (nextRaw === '' || /[/\\]/.test(nextRaw) || nextRaw.startsWith('.')) {
      sendJson(response, 400, { ok: false, message: '文件名不能带路径，也不能以点开头' })
      return
    }
    // 扩展名跟着原文件走：改了名却丢了 .gif，后面就认不出类型了。
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot) : ''
    const next = nextRaw.toLowerCase().endsWith(ext.toLowerCase()) ? nextRaw : nextRaw + ext
    if (!MEDIA_EXT.test(next)) {
      sendJson(response, 400, { ok: false, message: '扩展名必须是 gif / jpg / png / webp / mp4' })
      return
    }
    const target = join(safeDir, next)
    let exists = false
    try { await stat(target); exists = true } catch (e) { exists = false }
    if (exists) {
      sendJson(response, 409, { ok: false, message: '已经有同名文件了' })
      return
    }
    try { await rename(full, target) } catch (e) {
      sendJson(response, 500, { ok: false, message: '改名失败：' + String((e && e.message) || e) })
      return
    }
    sendJson(response, 200, { ok: true, name: next })
    return
  }

  // Only validated, existing library files reach the native pasteboard.
  if (action === 'clipboard-file') {
    const full = await fileInLibrary(safeDir, name)
    if (full === '') { sendJson(response, 404, { ok: false, message: '没有这个文件' }); return }
    if (process.platform !== 'darwin') {
      sendJson(response, 501, { ok: false, message: '文件剪贴板目前仅支持 macOS / File clipboard requires macOS' })
      return
    }
    try {
      await copyFileToPasteboard(full)
      sendJson(response, 200, { ok: true, mode: 'file', path: full })
    } catch (error) {
      sendJson(response, 500, { ok: false, message: '文件复制失败 / File copy failed: ' + String(error.message || error) })
    }
    return
  }

  if (action === 'copy') {
    const full = await fileInLibrary(safeDir, name)
    if (full === '') { sendJson(response, 404, { ok: false, message: '没有这个文件' }); return }
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    // 复制到本目录，重名就 -2：跟下载同一条规则。
    let target = join(safeDir, stem + '-copy' + ext)
    for (let n = 2; n <= 99; n += 1) {
      let exists = false
      try { await stat(target); exists = true } catch (e) { exists = false }
      if (!exists) break
      target = join(safeDir, stem + '-copy-' + String(n) + ext)
    }
    try { await copyFile(full, target) } catch (e) {
      sendJson(response, 500, { ok: false, message: '复制失败：' + String((e && e.message) || e) })
      return
    }
    sendJson(response, 200, { ok: true, name: target.slice(target.lastIndexOf(sep) + 1) })
    return
  }

  sendJson(response, 400, { ok: false, message: '不认识的 action：' + action })
}

async function doRecent (request, response) {
  const found = await listRecent()
  sendJson(response, 200, {
    ok: true,
    root: found.root,
    missing: found.missing === true,
    items: found.items,
  })
}

/**
 * 在访达里打开。
 *
 * 请求体：`{ dir }` 或 `{ dir, file }`。只接受库目录里面的路径。
 */
async function doOpen (request, response, rawBody) {
  let body = {}
  try { body = rawBody === '' ? {} : JSON.parse(rawBody) } catch (e) { body = {} }
  const dir = textOf(body.dir)
  const file = textOf(body.file)
  if (dir === '') {
    sendJson(response, 400, { ok: false, message: '缺少 dir' })
    return
  }
  const target = file === '' ? dir : join(dir, file)
  const safe = await insideLibrary(target)
  if (safe === '') {
    sendJson(response, 403, { ok: false, message: '只能打开下载目录里的东西' })
    return
  }
  let launched = true
  try {
    launched = openInFileManager(safe)
  } catch (e) {
    sendJson(response, 500, { ok: false, message: '打不开：' + String((e && e.message) || e) })
    return
  }
  sendJson(response, 200, { ok: true, opened: safe, launched })
}

/**
 * 装进 DSH。
 *
 * 注册信息刻意分成多步而不是一个 catch-all：每个路由的用途、方法、错误形状都
 * 不一样，分开写才看得出哪一段在做哪件事。
 */
export function apply (ctx) {
  const disposers = []
  const register = (path, handler) => {
    const dispose = ctx.webServer.register({ kind: 'exact', path, handler })
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  register(ROUTE_LIST, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    try {
      await doList(request, response)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_THUMB, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    try {
      await doThumb(request, response)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_SAVE, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    try {
      if (textOf(request.headers['content-type']).toLowerCase().indexOf('application/json') !== 0) {
        sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
        return
      }
      const raw = await readBody(request)
      await doSave(request, response, raw)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_RECENT, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    try {
      await doRecent(request, response)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_FILE, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    try {
      await doFile(request, response)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_FILES, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    try {
      if (textOf(request.headers['content-type']).toLowerCase().indexOf('application/json') !== 0) {
        sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
        return
      }
      const raw = await readBody(request)
      await doFiles(request, response, raw)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_PROGRESS, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    try {
      await doProgress(request, response)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  register(ROUTE_OPEN, async (request, response) => {
    const foreign = foreignCaller(request)
    if (foreign !== '') {
      sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    try {
      if (textOf(request.headers['content-type']).toLowerCase().indexOf('application/json') !== 0) {
        sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
        return
      }
      const raw = await readBody(request)
      await doOpen(request, response, raw)
    } catch (e) {
      sendJson(response, 500, { ok: false, message: String((e && e.message) || e) })
    }
  })

  ctx.effect(() => () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch (e) { /* 服务已经拆了就忽略 */ }
    }
    state.thumbs.clear()
  }, 'dsh-xgif: routes')
  // agent 侧的两个工具跟面板共用同一套取数逻辑。
  const unregisterTools = registerTools(ctx)
  ctx.effect(() => () => {
    try { unregisterTools() } catch (e) { /* 服务已经拆了就忽略 */ }
  }, 'dsh-xgif: tools')
}

/** 请求体上限：只收一个地址和编号，64 KiB 绰绰有余。 */
function readBody (request) {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    request.on('data', (chunk) => {
      total += chunk.length
      if (total > 64 * 1024) {
        resolve('')
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', () => resolve(''))
  })
}

// 让 agent 侧也能复用存盘逻辑，不必自己再拼一遍路径。
export { downloadDirFor, fileNameFor, MAX_GIF_BYTES }

/** 已下载过的贴子（面板用来提示"这个你下过了"）。保留备用，目前未接入。 */
export async function existingFiles (dir) {
  try {
    const names = await readdir(dir)
    return names.filter((n) => /\.gif$/i.test(n))
  } catch (e) {
    return []
  }
}
