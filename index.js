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
import { mkdir, writeFile, readdir, stat, realpath } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import {
  findPostUrl, listMedia, fetchMedia, mediaAvailability,
  downloadDirFor, fileNameFor, uniquePathFor, MAX_GIF_BYTES, KIND_INFO,
} from './xgif.mjs'
import { registerTools } from './tools/tools.js'

export const name = 'dsh-xgif'
export const inject = ['webServer', 'tools']

/** 面板与 Host 之间的五个路由。 */
const ROUTE_LIST = '/dsh-xgif/list'
const ROUTE_THUMB = '/dsh-xgif/thumb'
const ROUTE_SAVE = '/dsh-xgif/save'
const ROUTE_RECENT = '/dsh-xgif/recent'
const ROUTE_OPEN = '/dsh-xgif/open'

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
  saving: false,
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
        if (!/\.gif$/i.test(f)) continue
        let size = 0
        let at = info.mtimeMs
        try {
          const st = await stat(join(full, f))
          size = st.size
          at = st.mtimeMs
        } catch (e) { /* 单个文件读不到就按目录时间算 */ }
        files.push({ name: f, size, at })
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
      // 面板拿第一张当封面预览；取不到就退成文字，不影响排序。
      files: files.slice(0, 12).map((f) => ({ name: f.name, size: f.size, at: f.at })),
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
  if (state.saving) {
    sendJson(response, 409, { ok: false, message: '上一批还在下载，等一下再试' })
    return
  }
  state.saving = true
  try {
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
    try {
      await mkdir(dir, { recursive: true })
    } catch (e) {
      sendJson(response, 500, { ok: false, message: '建不了目录：' + String((e && e.message) || e) })
      return
    }

    const saved = []
    const failed = []
    for (const item of wanted) {
      const bytes = await fetchMedia(item)
      if (bytes.ok !== true) {
        failed.push({ index: item.index, kind: item.kind, message: String(bytes.why) })
        continue
      }
      const target = await uniquePathFor(dir, fileNameFor(listed.post, item))
      try {
        await writeFile(target, bytes.buffer)
        saved.push({
          index: item.index,
          kind: item.kind,
          path: target,
          bytes: bytes.buffer.length,
          width: item.width,
          height: item.height,
        })
      } catch (e) {
        failed.push({ index: item.index, kind: item.kind, message: '写盘失败：' + String((e && e.message) || e) })
      }
    }

    const kinds = {}
    for (const one of saved) kinds[one.kind] = (kinds[one.kind] || 0) + 1
    const tally = Object.keys(kinds)
      .map((k) => (KIND_INFO[k] ? KIND_INFO[k].label : k) + ' ' + String(kinds[k]))
      .join('、')

    sendJson(response, saved.length > 0 ? 200 : 502, {
      ok: saved.length > 0,
      post: listed.post,
      dir,
      saved,
      failed,
      message: saved.length === 0
        ? ('一个都没存下来：' + failed.map((f) => '#' + String(f.index) + ' ' + f.message).join('；'))
        : (failed.length > 0 ? ('存下 ' + String(saved.length) + ' 个（' + tally + '），' + String(failed.length) + ' 个失败') : ''),
    })
  } finally {
    state.saving = false
  }
}

/**
 * 最近下载：面板顶部那一栏。
 *
 * 没有目录时回 200 + 空列表，因为「还没下过」是正常状态，不是错误。
 */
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
