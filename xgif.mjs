/**
 * X 贴子的媒体取数 —— Host 与面板共用这一份。
 *
 * 为什么不用 x.com 本身：这台机器到 x.com / video.twimg.com 的 443 握不上手
 * （DNS 被污染成假 IP）。实测可用的通道：
 *
 *   ① api.fxtwitter.com/<user>/status/<id>   —— 帖子元数据，给出每个媒体的
 *      media id、原始地址、尺寸、缩略图；
 *   ② gif.fxtwitter.com/tweet_video/<id>.gif —— 服务端已转好的 GIF89a，
 *      真动图、无限循环。省掉本地 ffmpeg。
 *   ③ pbs.twimg.com 上的图片 —— 直连会被 reset，退到 wsrv.nl 图片代理；
 *   ④ video.twimg.com 上的 mp4 —— 只能走系统代理（CONNECT 隧道）。
 *
 * 全部只读公开数据，不需要登录、不需要 cookie、不碰用户的 X 账号。
 */
import { stat, open, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { connect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

export const MEDIA_HOST = 'gif.fxtwitter.com'
export const META_HOST = 'api.fxtwitter.com'
export const IMAGE_HOST = 'pbs.twimg.com'
export const VIDEO_HOSTS = new Set(['video.twimg.com'])

/** 各类型的单张上限。视频本来就大，给足；gif/图片不需要那么多。 */
export const MAX_BYTES = {
  gif: 10 * 1024 * 1024,
  photo: 20 * 1024 * 1024,
  video: 300 * 1024 * 1024,
}

/** 兼容旧名字：之前的调用方只认 GIF 的这一个上限。 */
export const MAX_GIF_BYTES = MAX_BYTES.gif

const MAX_META_BYTES = 2 * 1024 * 1024
const META_TIMEOUT_MS = 20000
const GIF_TIMEOUT_MS = 60000
const PROXY_TIMEOUT_MS = 90000

/** 类型的中文说法与落盘扩展名。 */
const KIND_INFO = {
  gif: { ext: 'gif', label: 'GIF' },
  photo: { ext: 'jpg', label: '图片' },
  video: { ext: 'mp4', label: '视频' },
}

/**
 * 从用户贴进来的东西里认出贴子。
 *
 * 接受这些写法（用户大概率是从分享菜单里粘的，形态很杂）：
 *   https://x.com/<user>/status/<id>
 *   https://twitter.com/<user>/status/<id>
 *   https://x.com/<user>/status/<id>/video/2      ← 编号
 *   https://x.com/<user>/status/<id>/photo/1
 *   https://x.com/<user>/status/<id>?s=20
 *   x.com/<user>/status/<id>                       （没写协议）
 *
 * 返回 null 表示这不像一条贴子地址。
 */
export function parsePostUrl (raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return null
  const m = /(?:^|[/@])([A-Za-z0-9_]{1,20})\/status(?:es)?\/(\d{1,25})(?:[/?#](.*))?$/i
    .exec(text)
  if (m === null) return null
  const user = m[1]
  const id = m[2]
  const tail = m[3] || ''
  // 尾部 /video/2 里的 2 是编号；/photo/1 同理。
  const idx = /\b(?:video|photo)\/(\d{1,3})\b/i.exec(tail)
  const label = idx === null ? '' : idx[1]
  return { user, id, label }
}

/** 从一段文本里挑出第一条贴子地址（用户可能连说明文字一起粘进来）。 */
export function findPostUrl (raw) {
  const text = typeof raw === 'string' ? raw : ''
  const m = /(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter|fxtwitter|vxtwitter)\.com\/[A-Za-z0-9_]{1,20}\/status(?:es)?\/\d{1,25}(?:[/?#]\S*)?/i.exec(text)
  if (m === null) return parsePostUrl(text)
  return parsePostUrl(m[0])
}

// ── 代理 ────────────────────────────────────────────────────────

/** 解析出来的代理；缓存的是结果本身（可能是空串），不是 Promise。 */
let proxyCache = null
let proxyPending = null

/**
 * 找出可用的 HTTP 代理。
 *
 * 顺序：XGIF_PROXY → HTTPS_PROXY/http(s)_proxy/ALL_PROXY → macOS 系统代理设置。
 * 视频所在的 video.twimg.com 在这台机器上只能经代理访问，所以这一步不是可选
 * 优化，是能不能下视频的分水岭。
 *
 * 返回 `{ host, port }` 或空串（表示没有代理）。结果缓存，`scutil` 只跑一次。
 */
export async function resolveProxy () {
  if (proxyCache !== null) return proxyCache
  // 并发调用共用同一次探测，别同时起好几个 scutil。
  if (proxyPending !== null) return proxyPending
  proxyPending = probeProxy().then((got) => {
    proxyCache = got
    proxyPending = null
    return got
  })
  return proxyPending
}

/** 测试用：忘掉缓存。 */
export function forgetProxy () {
  proxyCache = null
  proxyPending = null
}

function normaliseProxy (raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return ''
  const withScheme = /^[a-z]+:\/\//i.test(text) ? text : 'http://' + text
  try {
    const u = new URL(withScheme)
    if (u.hostname === '') return ''
    const port = u.port !== '' ? Number(u.port) : 8080
    return { host: u.hostname, port }
  } catch (e) {
    return ''
  }
}

async function probeProxy () {
  for (const key of ['XGIF_PROXY', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const got = normaliseProxy(process.env[key])
    if (got !== '') return got
  }
  if (process.platform !== 'darwin') return ''
  // macOS 的系统代理存在 preferences 里，命令行拿得到；解析失败就当没配。
  const text = await new Promise((resolve) => {
    execFile('scutil', ['--proxy'], { timeout: 4000 }, (error, stdout) => {
      resolve(error ? '' : String(stdout || ''))
    })
  })
  if (text === '') return ''
  const enabled = /HTTPSEnable\s*:\s*1/.test(text)
  const host = /HTTPSProxy\s*:\s*(\S+)/.exec(text)
  const port = /HTTPSPort\s*:\s*(\d+)/.exec(text)
  if (!enabled || host === null || port === null) return ''
  return { host: host[1], port: Number(port[1]) }
}

/**
 * 经 CONNECT 隧道取一个 https 资源。
 *
 * 只为了实现"本机直连不通时借系统代理出去"这一件事，所以刻意做得窄：GET、
 * 请求 `Accept-Encoding: identity`（不必解压）、只处理 content-length 和
 * chunked 两种长度，不跟随重定向。够用，且每一步都看得懂。
 */
function proxyGet (proxy, target, options) {
  const extra = (options && options.headers) || {}
  const onChunk = options && typeof options.onChunk === 'function' ? options.onChunk : null
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => { if (!settled) { settled = true; resolve(value) } }

    const host = target.hostname
    const port = target.port === '' ? 443 : Number(target.port)
    const sock = connect(proxy.port, proxy.host)
    let head = Buffer.alloc(0)

    const fail = (why) => { try { sock.destroy() } catch (e) {} done({ ok: false, why }) }

    sock.setTimeout(PROXY_TIMEOUT_MS, () => fail('proxy-timeout'))
    sock.on('error', (e) => fail('proxy-' + String((e && e.code) || (e && e.message) || e)))

    sock.on('connect', () => {
      sock.write('CONNECT ' + host + ':' + String(port) + ' HTTP/1.1\r\nHost: ' + host + ':' + String(port) + '\r\n\r\n')
    })

    const onHandshake = (chunk) => {
      head = Buffer.concat([head, chunk])
      const text = head.toString('latin1')
      if (!text.includes('\r\n\r\n')) return
      sock.removeListener('data', onHandshake)
      const first = text.split('\r\n')[0]
      if (!/ 200 /.test(first)) { fail('proxy-refused'); return }
      sock.setTimeout(0)
      startTls()
    }
    sock.on('data', onHandshake)

    function startTls () {
      const secure = tlsConnect({ socket: sock, servername: host }, () => {
        const path = (target.pathname || '') + (target.search || '')
        let head = 'GET ' + path + ' HTTP/1.1\r\n' +
          'Host: ' + host + '\r\n' +
          'User-Agent: dsh-xgif/1.1\r\n' +
          'Accept: */*\r\n' +
          'Accept-Encoding: identity\r\n'
        for (const key of Object.keys(extra)) {
          const value = extra[key]
          if (value === undefined || value === null) continue
          head += key + ': ' + String(value) + '\r\n'
        }
        secure.write(head + 'Connection: close\r\n\r\n')
      })
      const chunks = []
      secure.setTimeout(PROXY_TIMEOUT_MS, () => { try { secure.destroy() } catch (e) {} fail('tls-timeout') })
      secure.on('error', (e) => fail('tls-' + String((e && e.code) || (e && e.message) || e)))
      secure.on('data', (d) => chunks.push(d))
      secure.on('end', () => {
        const raw = Buffer.concat(chunks)
        const split = raw.indexOf('\r\n\r\n')
        if (split < 0) { fail('bad-response'); return }
        const headerText = raw.slice(0, split).toString('latin1')
        const lines = headerText.split('\r\n')
        const status = Number((/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0]) || [])[1] || 0)
        const headers = {}
        for (const line of lines.slice(1)) {
          const at = line.indexOf(':')
          if (at <= 0) continue
          headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim()
        }
        let body = raw.slice(split + 4)
        if (String(headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
          const decoded = dechunk(body)
          if (decoded === null) { fail('bad-chunked'); return }
          body = decoded
        }
        done({ ok: true, status, headers, buffer: body })
      })
    }
  })
}

/** 解 chunked。返回 null 表示流不完整 —— 宁可报错，也不要写出半截文件。 */
function dechunk (buffer) {
  const parts = []
  let at = 0
  while (at < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', at)
    if (lineEnd < 0) return null
    const sizeText = buffer.slice(at, lineEnd).toString('latin1').split(';')[0].trim()
    const size = parseInt(sizeText, 16)
    if (!isFinite(size) || size < 0) return null
    at = lineEnd + 2
    if (size === 0) return Buffer.concat(parts)
    if (at + size > buffer.length) return null
    parts.push(buffer.slice(at, at + size))
    at += size + 2
  }
  return Buffer.concat(parts)
}

/**
 * 取一个 https 资源：先直连，不通再试代理。
 *
 * 直连成功就不用代理，没配代理的机器也照常工作。
 */
async function fetchAny (url, timeoutMs) {
  try {
    const res = await globalThis.fetch(url, {
      headers: { accept: '*/*', 'user-agent': 'dsh-xgif/1.1' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    })
    if (res.ok === true) {
      const buffer = Buffer.from(await res.arrayBuffer())
      return { ok: true, buffer, viaProxy: false, contentType: String(res.headers.get('content-type') || '') }
    }
    // 4xx/5xx 说明已经连上了，换代理也没用。
    return { ok: false, why: 'HTTP ' + String(res.status), status: res.status }
  } catch (directError) {
    const directWhy = directError && directError.name === 'TimeoutError'
      ? 'timeout'
      : String((directError && directError.cause && directError.cause.code) || (directError && directError.message) || directError)
    const proxy = await resolveProxy()
    if (proxy === null || proxy === '') return { ok: false, why: directWhy, noProxy: true }
    let target
    try { target = new URL(url) } catch (e) { return { ok: false, why: 'bad-url' } }
    const viaProxy = await proxyGet(proxy, target)
    if (viaProxy.ok !== true) return { ok: false, why: 'direct ' + directWhy + ' / proxy ' + viaProxy.why }
    if (viaProxy.status < 200 || viaProxy.status > 299) {
      return { ok: false, why: 'proxy HTTP ' + String(viaProxy.status), status: viaProxy.status }
    }
    return { ok: true, buffer: viaProxy.buffer, viaProxy: true, contentType: String(viaProxy.headers['content-type'] || '') }
  }
}

// ── 元数据 ──────────────────────────────────────────────────────

async function getJson (url) {
  const got = await fetchAny(url, META_TIMEOUT_MS)
  if (got.ok !== true) return got
  if (got.buffer.length > MAX_META_BYTES) return { ok: false, why: 'too-large' }
  try {
    return { ok: true, value: JSON.parse(got.buffer.toString('utf8')) }
  } catch (e) {
    return { ok: false, why: 'not-json' }
  }
}

/**
 * 一条贴子里的全部媒体。
 *
 * 返回 `{ ok: true, post, items: [...] }`，每项：
 *   `index` 从 1 开始的编号（跟 x.com 地址里的 /video/N、/photo/N 对齐）
 *   `kind`  'gif' | 'photo' | 'video'
 *   `id`    media id（文件名与去重都靠它）
 *   `width` / `height`
 *   `thumb` 缩略图（视频/动图的封面，图片本身）
 *   `url`   实际要下载的地址
 *   `ext`   落盘扩展名
 */
export async function listMedia (post) {
  if (post === null || post === undefined) return { ok: false, message: '请先给出贴子地址' }
  const meta = await getJson('https://' + META_HOST + '/' + encodeURIComponent(post.user) + '/status/' + post.id)
  if (meta.ok !== true) {
    const why = String(meta.why)
    return {
      ok: false,
      message: why === 'HTTP 404'
        ? '这条贴子不存在或已被删除'
        : ('取贴子信息失败：' + why + (meta.noProxy === true ? '（这台机器连不上该站点，也没有可用代理）' : '')),
    }
  }
  const body = meta.value
  const code = body && typeof body.code === 'number' ? body.code : 200
  if (code !== 200) {
    return { ok: false, message: body && body.message ? String(body.message) : '取贴子信息失败' }
  }
  const tweet = body.tweet
  if (tweet === null || typeof tweet !== 'object') return { ok: false, message: '这条贴子没有可读的内容' }

  const media = tweet.media !== null && typeof tweet.media === 'object' ? tweet.media : {}
  // `all` 保留贴子里的原始顺序，编号靠它对齐。
  const all = Array.isArray(media.all) ? media.all : (Array.isArray(media.videos) ? media.videos : [])
  const items = []
  for (let i = 0; i < all.length; i += 1) {
    const one = all[i]
    if (one === null || typeof one !== 'object') continue
    const picked = pickMedia(one, i + 1)
    if (picked !== null) items.push(picked)
  }

  const author = tweet.author && typeof tweet.author.screen_name === 'string' ? tweet.author.screen_name : post.user
  return {
    ok: true,
    post: {
      user: author,
      id: post.id,
      text: typeof tweet.text === 'string' ? tweet.text : '',
      url: 'https://x.com/' + author + '/status/' + post.id,
      createdAt: typeof tweet.created_at === 'string' ? tweet.created_at : '',
    },
    items,
    note: items.length === 0 ? '这条贴子里没有可下载的媒体' : '',
  }
}

/** 兼容旧名字。 */
export const listGifs = listMedia

/**
 * 把 api 回来的一个媒体条目变成一个可下载项。
 *
 * 地址来自远端 JSON，所以这里只认「与该类型匹配的固定主机」；不匹配就丢掉，
 * 不让一个被篡改的响应把任意 URL 变成下载目标。
 */
function pickMedia (one, index) {
  const type = String(one.type || '').toLowerCase()
  const width = Number(one.width) || 0
  const height = Number(one.height) || 0
  const thumb = typeof one.thumbnail_url === 'string' ? one.thumbnail_url : ''
  const rawUrl = typeof one.url === 'string' ? one.url : ''

  if (type === 'gif') {
    const m = /tweet_video\/([A-Za-z0-9_-]+)\./i.exec(rawUrl)
    if (m === null) return null
    const id = m[1]
    return {
      index,
      kind: 'gif',
      id,
      width,
      height,
      thumb,
      ext: 'gif',
      source: rawUrl,
      url: 'https://' + MEDIA_HOST + '/tweet_video/' + id + '.gif',
    }
  }

  if (type === 'photo') {
    // 图片的 url 已经是 pbs.twimg.com 上的直链；只校验主机，路径交给它自己。
    let parsed
    try { parsed = new URL(rawUrl) } catch (e) { return null }
    if (parsed.protocol !== 'https:' || parsed.hostname !== IMAGE_HOST) return null
    const idMatch = /\/media\/([A-Za-z0-9_-]+)/.exec(parsed.pathname)
    const ext = (parsed.searchParams.get('format') || 'jpg').toLowerCase()
    const safeExt = /^(jpg|jpeg|png|webp|gif)$/.test(ext) ? (ext === 'jpeg' ? 'jpg' : ext) : 'jpg'
    return {
      index,
      kind: 'photo',
      id: idMatch === null ? 'p' + String(index) : idMatch[1],
      width,
      height,
      thumb: thumb === '' ? rawUrl : thumb,
      ext: safeExt,
      source: rawUrl,
      url: rawUrl,
    }
  }

  if (type === 'video') {
    // 优先用无音轨的 mp4（体积小、也是 X 自己给的那份）。
    let best = rawUrl
    if (Array.isArray(one.variants)) {
      for (const v of one.variants) {
        if (v && typeof v.url === 'string' && v.content_type === 'video/mp4') best = v.url
      }
    }
    let parsed
    try { parsed = new URL(best) } catch (e) { return null }
    if (parsed.protocol !== 'https:' || !VIDEO_HOSTS.has(parsed.hostname)) return null
    const idMatch = /\/([A-Za-z0-9_-]+)\.mp4$/.exec(parsed.pathname)
    return {
      index,
      kind: 'video',
      id: idMatch === null ? 'v' + String(index) : idMatch[1],
      width,
      height,
      thumb,
      ext: 'mp4',
      source: best,
      url: best,
    }
  }

  return null
}

/**
 * 下载一个媒体项。
 *
 * 每类都校验主机 + 落盘魔数：下载地址来自远端 JSON，不该让一个被篡改的响应
 * 把任意 URL 变成"存盘"目标；存下来的东西也必须真的是它声称的类型。
 */
export async function fetchMedia (item) {
  if (item === null || typeof item !== 'object') return { ok: false, why: 'bad-item' }
  const kind = String(item.kind || '')
  const url = String(item.url || '')
  let parsed
  try { parsed = new URL(url) } catch (e) { return { ok: false, why: 'bad-url' } }
  if (parsed.protocol !== 'https:') return { ok: false, why: 'not-https' }

  if (kind === 'gif') {
    if (parsed.hostname !== MEDIA_HOST) return { ok: false, why: 'host-not-allowed' }
    if (!/^\/tweet_video\/[A-Za-z0-9_-]+\.gif$/.test(parsed.pathname)) return { ok: false, why: 'bad-path' }
  } else if (kind === 'photo') {
    if (parsed.hostname !== IMAGE_HOST) return { ok: false, why: 'host-not-allowed' }
  } else if (kind === 'video') {
    if (!VIDEO_HOSTS.has(parsed.hostname)) return { ok: false, why: 'host-not-allowed' }
    if (!/\.mp4$/i.test(parsed.pathname)) return { ok: false, why: 'bad-path' }
  } else {
    return { ok: false, why: 'unknown-kind' }
  }

  const limit = MAX_BYTES[kind] || MAX_BYTES.gif
  // 图片先走 wsrv.nl 代理：这台机器上 pbs 直连会被 reset，而 wsrv 只适合图片。
  if (kind === 'photo') {
    const proxied = await fetchAny('https://wsrv.nl/?url=' + encodeURIComponent(url), GIF_TIMEOUT_MS)
    if (proxied.ok === true && proxied.buffer.length > 0 && isMagic(kind, proxied.buffer)) {
      if (proxied.buffer.length > limit) return { ok: false, why: 'too-large' }
      return { ok: true, buffer: proxied.buffer }
    }
  }

  const got = await fetchAny(url, kind === 'video' ? PROXY_TIMEOUT_MS : GIF_TIMEOUT_MS)
  if (got.ok !== true) return { ok: false, why: String(got.why) }
  if (got.buffer.length === 0) return { ok: false, why: 'empty' }
  if (got.buffer.length > limit) return { ok: false, why: 'too-large' }
  if (!isMagic(kind, got.buffer)) return { ok: false, why: 'not-' + kind }
  return { ok: true, buffer: got.buffer }
}

/** 兼容旧名字：只下 GIF。 */
export function fetchGifBytes (url) {
  return fetchMedia({ kind: 'gif', url })
}

/** 魔数校验。不是声称的类型就不写盘。 */
function isMagic (kind, buffer) {
  if (buffer.length < 12) return false
  if (kind === 'gif') return buffer.slice(0, 6).toString('latin1').indexOf('GIF8') === 0
  if (kind === 'video') return buffer.slice(4, 8).toString('latin1') === 'ftyp'
  // 图片：jpeg / png / webp / gif 都认。
  const head = buffer.slice(0, 12)
  if (head[0] === 0xff && head[1] === 0xd8) return true
  if (head.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return true
  if (head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP') return true
  if (buffer.slice(0, 6).toString('latin1').indexOf('GIF8') === 0) return true
  return false
}

/** 这个类型现在能不能真的下？（视频需要代理） */
export async function mediaAvailability (kind) {
  if (kind !== 'video') return { ok: true }
  const proxy = await resolveProxy()
  if (proxy === null || proxy === '') {
    return { ok: false, why: '下视频需要经代理访问 video.twimg.com，但没找到可用代理（可用环境变量 XGIF_PROXY 指定）' }
  }
  return { ok: true, via: proxy.host + ':' + String(proxy.port) }
}

// ── 落盘 ────────────────────────────────────────────────────────

/**
 * 存盘目录：`~/Downloads/x-gifs/<贴子ID>/`
 *
 * 用贴子 ID 而不是作者名分目录，因为 ID 唯一、不会因为改名或大小写打架；
 * 文件名里的作者和尺寸是给人看的。
 */
export function downloadDirFor (home, post) {
  const base = home && home !== '' ? home : ''
  if (base === '') return ''
  return base + '/x-gifs/' + post.id
}

/** 一项媒体在盘上的文件名：`作者_序号_宽x高.扩展名`。 */
export function fileNameFor (post, item) {
  const who = String(post && post.user ? post.user : 'x').replace(/[^A-Za-z0-9_-]/g, '')
  const kind = String(item && item.kind ? item.kind : 'gif')
  const ext = String(item && item.ext ? item.ext : KIND_INFO[kind] ? KIND_INFO[kind].ext : 'gif')
  const size = item.width > 0 && item.height > 0 ? item.width + 'x' + item.height : kind
  return who + '_' + String(item.index).padStart(2, '0') + '_' + size + '.' + ext
}

/**
 * 挑一个还没被占用的路径，重名时补 `-2`、`-3`。
 *
 * 不覆盖已有文件：同一个贴子下过两次时，第二次该是"我已经有了"，
 * 而不是把用户手里那份（可能改过、动过）悄悄换掉。
 */
export async function uniquePathFor (dir, baseName) {
  const text = String(baseName)
  const dot = text.lastIndexOf('.')
  const stem = dot > 0 ? text.slice(0, dot) : text
  const ext = dot > 0 ? text.slice(dot) : ''
  let candidate = join(dir, text)
  for (let n = 2; n <= 99; n += 1) {
    let exists = false
    try { await stat(candidate); exists = true } catch (e) { exists = false }
    if (!exists) return candidate
    candidate = join(dir, stem + '-' + String(n) + ext)
  }
  return join(dir, stem + '-' + String(Date.now()) + ext)
}

export { KIND_INFO }

// ── 流式下载（断点续传 + 进度） ──────────────────────────────────

/**
 * 把一项媒体流式写到 `target`。
 *
 * 断点续传怎么做的：先看 `target` 已经有多少字节，然后用 `Range: bytes=<n>-`
 * 只请求剩下的那部分，用追加模式写。所以
 *
 *   - 第一次下载：文件不存在，n = 0，退化成普通 GET；
 *   - 中途断了：已完成的部分留在盘上，下次从断点接着下；
 *   - 已经下完：n 等于总长，直接认领，一个字节都不再请求。
 *
 * 为什么用 `.part` 后缀：半截文件被当成成品会让用户以为下好了。`.part` 一眼
 * 看得出没完成，而「已下载」列表只认最终扩展名，自然不会把它算进去。
 *
 * `onProgress(bytes)` 每收到一块就调一次，用来更新进度条。
 */
export async function downloadToFile (item, target, options) {
  const opts = options || {}
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null
  const limit = MAX_BYTES[item.kind] || MAX_BYTES.gif
  const partPath = target + '.part'

  const allowed = checkTarget(item)
  if (allowed !== '') return { ok: false, why: allowed }

  let have = 0
  try {
    const info = await stat(partPath)
    have = info.size
  } catch (e) {
    have = 0
  }
  // 已经在盘上但没标 .part 的完整文件：不覆盖，让调用方换个名字。
  let finalExists = false
  try { await stat(target); finalExists = true } catch (e) { finalExists = false }
  if (finalExists) return { ok: false, why: 'exists' }

  if (have > limit) {
    // 上次留下的半截已经超过上限，清掉重来。
    await removeQuietly(partPath)
    have = 0
  }

  const headers = have > 0 ? { Range: 'bytes=' + String(have) + '-' } : {}
  let received = 0
  let total = 0
  let resumed = have > 0

  const write = async (chunk) => {
    if (chunk.length === 0) return
    received += chunk.length
    if (have + received > limit) throw new Error('too-large')
    await appendChunk(partPath, chunk)
    if (onProgress !== null) onProgress(have + received, total > 0 ? total : have + received)
  }

  // 优先直连，直连不通再走代理 —— 与 fetchAny 同样的取舍，只是这里要流。
  let failure = ''
  try {
    const res = await globalThis.fetch(item.url, {
      headers: { accept: '*/*', 'user-agent': 'dsh-xgif/1.2', ...headers },
      signal: AbortSignal.timeout(item.kind === 'video' ? PROXY_TIMEOUT_MS : GIF_TIMEOUT_MS),
      redirect: 'follow',
    })
    if (res.status === 416) {
      // 服务器说这个范围没内容了：说明我们手上的已经够全。
      const done = await finalise(partPath, target, item)
      return done.ok === true ? { ok: true, bytes: have, resumed: true, path: target } : done
    }
    if (res.status === 206) {
      const range = String(res.headers.get('content-range') || '')
      const m = /\/(\d+)\s*$/.exec(range)
      if (m !== null) total = Number(m[1])
    } else if (res.status === 200) {
      total = Number(res.headers.get('content-length') || '0')
      // 服务器不支持 Range 却回了 200：只能从头写，把半截丢掉。
      if (have > 0) { await removeQuietly(partPath); have = 0; resumed = false }
    } else if (res.status === 404 || res.status === 403) {
      return { ok: false, why: 'HTTP ' + String(res.status) }
    } else {
      return { ok: false, why: 'HTTP ' + String(res.status) }
    }
    if (res.body === null) return { ok: false, why: 'no-body' }
    for await (const chunk of res.body) {
      await write(Buffer.from(chunk))
    }
  } catch (e) {
    failure = String((e && e.cause && e.cause.code) || (e && e.message) || e)
    // 直连失败时如果还没有任何进展，就再试代理。
    if (received === 0 && item.kind !== 'photo') {
      const proxy = await resolveProxy()
      if (proxy !== '' && proxy !== null) {
        let target2
        try { target2 = new URL(item.url) } catch (err) { return { ok: false, why: 'bad-url' } }
        const streamed = await proxyStream(proxy, target2, headers, write, (t) => { total = t })
        if (streamed.ok === true) {
          failure = ''
        } else {
          return { ok: false, why: 'direct ' + failure + ' / proxy ' + streamed.why }
        }
      }
    }
    if (failure !== '') {
      // 已经写下来的部分保留在 .part 里，下次能接着下。
      return { ok: false, why: failure, partial: have + received }
    }
  }

  // 服务端没给总长时按已有字节当总长。
  const finalBytes = have + received
  if (finalBytes === 0) return { ok: false, why: 'empty' }
  if (total > 0 && finalBytes !== total) {
    return { ok: false, why: 'incomplete', partial: finalBytes, expected: total }
  }

  const done = await finalise(partPath, target, item)
  if (done.ok !== true) return done
  return { ok: true, bytes: finalBytes, resumed, path: target }
}

/**
 * 经代理流式取。
 *
 * 与 proxyGet 的区别：不把响应堆在内存里，收到一块就交给调用方写出去，
 * 这样大视频也不会把内存吃满。
 */
function proxyStream (proxy, target, headers, write, setTotal) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => { if (!settled) { settled = true; resolve(value) } }
    const host = target.hostname
    const port = target.port === '' ? 443 : Number(target.port)
    const sock = connect(proxy.port, proxy.host)
    let head = Buffer.alloc(0)

    const fail = (why) => { try { sock.destroy() } catch (e) {} done({ ok: false, why }) }
    sock.setTimeout(PROXY_TIMEOUT_MS, () => fail('proxy-timeout'))
    sock.on('error', (e) => fail('proxy-' + String((e && e.code) || '')))
    sock.on('connect', () => {
      sock.write('CONNECT ' + host + ':' + String(port) + ' HTTP/1.1\r\nHost: ' + host + ':' + String(port) + '\r\n\r\n')
    })

    const onHandshake = (chunk) => {
      head = Buffer.concat([head, chunk])
      const text = head.toString('latin1')
      if (!text.includes('\r\n\r\n')) return
      sock.removeListener('data', onHandshake)
      if (!/ 200 /.test(text.split('\r\n')[0])) { fail('proxy-refused'); return }
      sock.setTimeout(0)
      startTls()
    }
    sock.on('data', onHandshake)

    function startTls () {
      const secure = tlsConnect({ socket: sock, servername: host }, () => {
        let req = 'GET ' + (target.pathname || '/') + (target.search || '') + ' HTTP/1.1\r\n' +
          'Host: ' + host + '\r\n' +
          'User-Agent: dsh-xgif/1.2\r\n' +
          'Accept: */*\r\n' +
          'Accept-Encoding: identity\r\n'
        for (const key of Object.keys(headers || {})) {
          const value = headers[key]
          if (value === undefined || value === null) continue
          req += key + ': ' + String(value) + '\r\n'
        }
        secure.write(req + 'Connection: close\r\n\r\n')
      })

      let headerDone = false
      let pending = Buffer.alloc(0)
      let chunked = false
      let remainder = Buffer.alloc(0)
      let chain = Promise.resolve()

      secure.setTimeout(PROXY_TIMEOUT_MS, () => { try { secure.destroy() } catch (e) {} fail('tls-timeout') })
      secure.on('error', (e) => fail('tls-' + String((e && e.code) || (e && e.message) || e)))

      secure.on('data', (data) => {
        chain = chain.then(async () => {
          if (!headerDone) {
            pending = Buffer.concat([pending, data])
            const split = pending.indexOf('\r\n\r\n')
            if (split < 0) return
            const headerText = pending.slice(0, split).toString('latin1')
            const lines = headerText.split('\r\n')
            const status = Number((/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0]) || [])[1] || 0)
            if (status !== 200 && status !== 206) { fail('HTTP ' + String(status)); return }
            const map = {}
            for (const line of lines.slice(1)) {
              const at = line.indexOf(':')
              if (at <= 0) continue
              map[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim()
            }
            chunked = String(map['transfer-encoding'] || '').toLowerCase().includes('chunked')
            const range = String(map['content-range'] || '')
            const m = /\/(\d+)\s*$/.exec(range)
            if (m !== null) setTotal(Number(m[1]))
            else if (map['content-length'] !== undefined) setTotal(Number(map['content-length']))
            headerDone = true
            remainder = pending.slice(split + 4)
            pending = Buffer.alloc(0)
            if (remainder.length > 0) await feed(remainder)
            return
          }
          await feed(data)
        }).catch((e) => fail(String((e && e.message) || e)))
      })

      async function feed (buf) {
        if (buf.length === 0) return
        if (!chunked) { await write(buf); return }
        remainder = Buffer.concat([remainder, buf])
        for (;;) {
          const lineEnd = remainder.indexOf('\r\n')
          if (lineEnd < 0) return
          const sizeText = remainder.slice(0, lineEnd).toString('latin1').split(';')[0].trim()
          const size = parseInt(sizeText, 16)
          if (!isFinite(size)) { fail('bad-chunked'); return }
          if (size === 0) { done({ ok: true }); return }
          if (remainder.length < lineEnd + 2 + size + 2) return
          const piece = remainder.slice(lineEnd + 2, lineEnd + 2 + size)
          remainder = remainder.slice(lineEnd + 2 + size + 2)
          await write(piece)
        }
      }

      secure.on('end', () => {
        chain.then(() => { if (!settled) done({ ok: true }) }).catch((e) => fail(String((e && e.message) || e)))
      })
    }
  })
}

/** 媒体项的主机 / 路径白名单。返回空串表示通过。 */
export function checkTarget (item) {
  const kind = String(item && item.kind ? item.kind : '')
  let parsed
  try { parsed = new URL(String(item && item.url ? item.url : '')) } catch (e) { return 'bad-url' }
  if (parsed.protocol !== 'https:') return 'not-https'
  if (kind === 'gif') {
    if (parsed.hostname !== MEDIA_HOST) return 'host-not-allowed'
    if (!/^\/tweet_video\/[A-Za-z0-9_-]+\.gif$/.test(parsed.pathname)) return 'bad-path'
    return ''
  }
  if (kind === 'photo') {
    return parsed.hostname === IMAGE_HOST ? '' : 'host-not-allowed'
  }
  if (kind === 'video') {
    if (!VIDEO_HOSTS.has(parsed.hostname)) return 'host-not-allowed'
    if (!/\.mp4$/i.test(parsed.pathname)) return 'bad-path'
    return ''
  }
  return 'unknown-kind'
}

/**
 * 把 `.part` 变成正式文件，顺便校验魔数。
 *
 * 校验放在改名之前：不是该有的类型就别留下一个坏文件。校验失败时把 `.part`
 * 删掉 —— 它已经确定是废的，留着只会让下次续传接着拼垃圾。
 */
async function finalise (partPath, target, item) {
  let size = 0
  try {
    const info = await stat(partPath)
    size = info.size
  } catch (e) {
    return { ok: false, why: 'no-part' }
  }
  if (size === 0) { await removeQuietly(partPath); return { ok: false, why: 'empty' } }
  const head = await readHead(partPath, 12)
  if (!isMagic(item.kind, head)) {
    await removeQuietly(partPath)
    return { ok: false, why: 'not-' + String(item.kind) }
  }
  try {
    await rename(partPath, target)
  } catch (e) {
    return { ok: false, why: 'rename-failed' }
  }
  return { ok: true, bytes: size }
}

async function readHead (path, n) {
  const handle = await open(path, 'r')
  try {
    const buf = Buffer.alloc(n)
    await handle.read(buf, 0, n, 0)
    return buf
  } finally {
    await handle.close()
  }
}

async function appendChunk (path, chunk) {
  const handle = await open(path, 'a')
  try {
    await handle.write(chunk, 0, chunk.length, null)
  } finally {
    await handle.close()
  }
}

async function removeQuietly (path) {
  try { await unlink(path) } catch (e) { /* 本来就没有就算了 */ }
}
