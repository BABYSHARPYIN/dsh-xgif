/**
 * X GIF 的取数逻辑 —— Host 与面板共用这一份。
 *
 * 为什么不用 x.com 本身：这台机器到 x.com / pbs.twimg.com / video.twimg.com 的
 * 443 端口在 TCP 层就握不上手（DNS 也被污染成假 IP），抓原贴页面再解析这条路
 * 走不通。实测可用的两条通道：
 *
 *   ① api.fxtwitter.com/<user>/status/<id>   —— 帖子元数据，给出每个 gif 的
 *      media id、原始 mp4 地址、尺寸、缩略图；
 *   ② gif.fxtwitter.com/tweet_video/<id>.gif —— 服务端已转好的 GIF89a，
 *      真动图、无限循环。省掉本地 ffmpeg（这台机器上本来也没装）。
 *
 * 两者都只读公开数据，不需要登录、不需要 cookie、不碰用户的 X 账号。
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 一条贴子里的一张 GIF。 */
export const MEDIA_HOST = 'gif.fxtwitter.com'
export const META_HOST = 'api.fxtwitter.com'
/** 单张 GIF 上限。实测 1~2 MB；10 MB 只是防空转的一个天花板。 */
export const MAX_GIF_BYTES = 10 * 1024 * 1024

/** 单次 HTTP 上限，避免某个坏响应把内存吃满。 */
const MAX_META_BYTES = 2 * 1024 * 1024
const META_TIMEOUT_MS = 20000
const GIF_TIMEOUT_MS = 60000

/**
 * 从用户贴进来的东西里认出贴子。
 *
 * 接受这些写法（用户大概率是从分享菜单里粘的，形态很杂）：
 *   https://x.com/<user>/status/<id>
 *   https://twitter.com/<user>/status/<id>
 *   https://x.com/<user>/status/<id>/video/2      ← 编号
 *   https://x.com/<user>/status/<id>?s=20
 *   https://fxtwitter.com/<user>/status/<id>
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
  // 尾部 /video/2 里的 2 是编号；有的是 /photo/1，也接受，但只对 gif 有意义。
  const idx = /\bvideo\/(\d{1,3})\b/i.exec(tail)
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

function httpsGetJson (url) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => { if (!settled) { settled = true; resolve(value) } }
    let req
    try {
      req = globalThis.fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'dsh-xgif/1.0 (+https://github.com/)',
        },
        signal: AbortSignal.timeout(META_TIMEOUT_MS),
        redirect: 'follow',
      })
    } catch (e) {
      done({ ok: false, why: String((e && e.message) || e) })
      return
    }
    req.then((res) => {
      if (!res.ok) {
        done({ ok: false, why: 'HTTP ' + String(res.status) })
        return undefined
      }
      const declared = Number(res.headers.get('content-length') || '0')
      if (declared > MAX_META_BYTES) {
        done({ ok: false, why: 'too-large' })
        return undefined
      }
      return res.text().then((text) => {
        if (text.length > MAX_META_BYTES) {
          done({ ok: false, why: 'too-large' })
          return
        }
        try {
          done({ ok: true, value: JSON.parse(text) })
        } catch (e) {
          done({ ok: false, why: 'not-json' })
        }
      })
    }).catch((e) => {
      const code = e && e.name === 'TimeoutError' ? 'timeout' : String((e && e.cause && e.cause.code) || (e && e.message) || e)
      done({ ok: false, why: code })
    })
  })
}

/**
 * 一条贴子的全部 GIF。
 *
 * 返回 `{ ok: true, post, gifs: [...] }`，每张 gif：
 *   `index` 从 1 开始的编号（跟 x.com 地址里的 /video/N 对齐）
 *   `id`    media id，也是下载地址里的那一段
 *   `width` / `height`  原始尺寸
 *   `thumb` 缩略图（面板拿来当封面，也用来在下载前确认画面）
 *   `source` 原始 mp4 地址（一般下不了，留作记录）
 *   `url`   已经转好的 GIF 下载地址
 */
export async function listGifs (post) {
  if (post === null || post === undefined) return { ok: false, message: '请先给出贴子地址' }
  const meta = await httpsGetJson(
    'https://' + META_HOST + '/' + encodeURIComponent(post.user) + '/status/' + post.id,
  )
  if (meta.ok !== true) {
    return { ok: false, message: meta.why === 'HTTP 404' ? '这条贴子不存在或已被删除' : ('取贴子信息失败：' + String(meta.why)) }
  }
  const body = meta.value
  const code = body && typeof body.code === 'number' ? body.code : 200
  if (code !== 200) {
    return { ok: false, message: body && body.message ? String(body.message) : '取贴子信息失败' }
  }
  const tweet = body.tweet
  if (tweet === null || typeof tweet !== 'object') return { ok: false, message: '这条贴子没有可读的内容' }
  const media = tweet.media
  const list = media && Array.isArray(media.videos) ? media.videos : []
  const gifs = []
  for (const v of list) {
    // 只有 gif 才收：x.com 的普通视频（type=video）是 mp4 转不了真 GIF，
    // 也跟这个插件的用途无关。
    if (v === null || typeof v !== 'object' || v.type !== 'gif') continue
    const source = typeof v.url === 'string' ? v.url : ''
    const idMatch = /tweet_video\/([A-Za-z0-9_-]+)\./i.exec(source)
    if (idMatch === null) continue
    const id = idMatch[1]
    gifs.push({
      index: gifs.length + 1,
      id,
      width: Number(v.width) || 0,
      height: Number(v.height) || 0,
      thumb: typeof v.thumbnail_url === 'string' ? v.thumbnail_url : '',
      source,
      url: 'https://' + MEDIA_HOST + '/tweet_video/' + id + '.gif',
    })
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
    gifs,
    // 贴子里有视频但一张 gif 都没有时，把话说明白，免得用户以为插件坏了。
    note: gifs.length === 0
      ? (list.length > 0 ? '这条贴子里只有视频，没有 GIF' : '这条贴子里没有动图')
      : '',
  }
}

/**
 * 下载一张 GIF 的字节。
 *
 * 只允许 MEDIA_HOST，且必须是 GIF 魔数 —— 下载地址来自远端 JSON，不该让一个
 * 被篡改的响应把任意 URL 变成"存盘"目标；存下来的东西也必须是 GIF。
 */
export async function fetchGifBytes (url) {
  let parsed
  try { parsed = new URL(url) } catch (e) { return { ok: false, why: 'bad-url' } }
  if (parsed.protocol !== 'https:' || parsed.host !== MEDIA_HOST) return { ok: false, why: 'host-not-allowed' }
  if (!/^\/tweet_video\/[A-Za-z0-9_-]+\.gif$/.test(parsed.pathname)) return { ok: false, why: 'bad-path' }
  try {
    const res = await globalThis.fetch(parsed.toString(), {
      headers: { accept: 'image/gif,application/octet-stream', 'user-agent': 'dsh-xgif/1.0' },
      signal: AbortSignal.timeout(GIF_TIMEOUT_MS),
      redirect: 'follow',
    })
    if (!res.ok) return { ok: false, why: 'HTTP ' + String(res.status) }
    const declared = Number(res.headers.get('content-length') || '0')
    if (declared > MAX_GIF_BYTES) return { ok: false, why: 'too-large' }
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_GIF_BYTES) return { ok: false, why: 'too-large' }
    if (buffer.length < 6 || buffer.slice(0, 6).toString('latin1').indexOf('GIF8') !== 0) {
      return { ok: false, why: 'not-gif' }
    }
    return { ok: true, buffer }
  } catch (e) {
    const code = e && e.name === 'TimeoutError' ? 'timeout' : String((e && e.cause && e.cause.code) || (e && e.message) || e)
    return { ok: false, why: code }
  }
}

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

/** 一张 gif 在盘上的文件名：`作者_序号_宽x高.gif`。 */
export function fileNameFor (post, gif) {
  const who = String(post && post.user ? post.user : 'x').replace(/[^A-Za-z0-9_-]/g, '')
  const size = gif.width > 0 && gif.height > 0 ? gif.width + 'x' + gif.height : 'gif'
  return who + '_' + String(gif.index).padStart(2, '0') + '_' + size + '.gif'
}

/**
 * 挑一个还没被占用的路径，重名时补 `-2`、`-3`。
 *
 * 不覆盖已有文件：同一个贴子下过两次时，第二次该是"我已经有了"，
 * 而不是把用户手里那份（可能改过、动过）悄悄换掉。
 */
export async function uniquePathFor (dir, baseName) {
  const stem = String(baseName).replace(/\.gif$/i, '')
  let candidate = join(dir, String(baseName))
  for (let n = 2; n <= 99; n += 1) {
    let exists = false
    try { await stat(candidate); exists = true } catch (e) { exists = false }
    if (!exists) return candidate
    candidate = join(dir, stem + '-' + String(n) + '.gif')
  }
  return join(dir, stem + '-' + String(Date.now()) + '.gif')
}
