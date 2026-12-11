/**
 * agent 侧的工具：把 X 贴子里的媒体（GIF / 图片 / 视频）存到本地。
 *
 * 与面板走同一份 xgif.mjs，所以地址解析、域名白名单、文件名规则只有一套。
 * 工具单独写的好处是：用户说「把这个帖子的图存下来」时，不必绕去面板。
 *
 * 刻意不 import `@deepseek-ai/dsh-tools`：它在桌面版 profile 里是 optional peer，
 * 拿不到时整条插件都会激活失败。`ctx.tools.register` 接受的就是普通的定义对象。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  findPostUrl, listMedia, fetchMedia, mediaAvailability,
  downloadDirFor, fileNameFor, uniquePathFor, KIND_INFO,
} from '../xgif.mjs'

function downloadRoot () {
  const override = typeof process.env.XGIF_DOWNLOAD_DIR === 'string' ? process.env.XGIF_DOWNLOAD_DIR : ''
  return override !== '' ? override : join(homedir(), 'Downloads')
}

const textOut = (value) => [{ type: 'text', text: String(value.text || '') }]

/** 一个媒体项的简称，用在列表与结果里。 */
function labelOf (item) {
  const info = KIND_INFO[item.kind]
  return info === undefined ? item.kind : info.label
}

function sizeText (bytes) {
  if (!(bytes > 0)) return ''
  if (bytes < 1024 * 1024) return String(Math.round(bytes / 1024)) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function registerTools (ctx) {
  const disposers = []
  const tool = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  tool({
    name: 'xgif_list',
    description: '列出 X（Twitter）贴子里的全部媒体：编号、类型（GIF / 图片 / 视频）、尺寸、下载地址。只读，不下载。'
      + '\n贴上贴子地址即可，例如 https://x.com/某人/status/1234567890。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '贴子地址（x.com / twitter.com 都行，可以连说明文字一起粘）' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          count: { type: 'number' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'number' },
                kind: { type: 'string' },
                width: { type: 'number' },
                height: { type: 'number' },
                url: { type: 'string' },
              },
            },
          },
        },
        required: ['text', 'count'],
      },
      render: (_args, value) => textOut(value),
    },
    async execute (args) {
      const post = findPostUrl(String((args && args.url) || ''))
      if (post === null) return { text: '这不像 x.com 的贴子地址（需要形如 https://x.com/某人/status/数字）', count: 0 }
      const listed = await listMedia(post)
      if (listed.ok !== true) return { text: String(listed.message || '取贴子信息失败'), count: 0 }
      if (listed.items.length === 0) return { text: listed.note || '这条帖子里没有可下载的媒体', count: 0 }

      const lines = listed.items.map((it) =>
        '#' + String(it.index) + '  ' + labelOf(it).padEnd(4, ' ') + '  ' +
        (it.width > 0 ? it.width + '×' + it.height : '') + '  ' + it.url)
      const kinds = {}
      for (const it of listed.items) kinds[it.kind] = (kinds[it.kind] || 0) + 1
      const tally = Object.keys(kinds)
        .map((k) => (KIND_INFO[k] ? KIND_INFO[k].label : k) + ' ' + String(kinds[k]))
        .join('、')
      const video = await mediaAvailability('video')
      return {
        text: '@' + listed.post.user + ' 这条贴子里有 ' + String(listed.items.length) + ' 个媒体（' + tally + '）：\n'
          + lines.join('\n')
          + (video.ok !== true ? '\n\n注意：' + String(video.why) : '')
          + '\n\n要存到本地就用 xgif_download（不给 index 就全下）。',
        count: listed.items.length,
        items: listed.items.map((it) => ({ index: it.index, kind: it.kind, width: it.width, height: it.height, url: it.url })),
      }
    },
  })

  tool({
    name: 'xgif_download',
    description: '把 X（Twitter）贴子里的媒体存到本地，默认存到 ~/Downloads/x-gifs/<贴子ID>/ 下，重名不覆盖。'
      + '\n支持 GIF、图片和视频。不给 index 就下载全部；给了就只下那几个（可以给多个）。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '贴子地址；地址里带 /video/2 时默认只下第 2 项' },
        index: { type: 'number', description: '只下第几项（从 1 开始）；省略则按地址里的编号，地址也没编号就全下' },
        indexes: {
          type: 'array',
          items: { type: 'number' },
          description: '只下这几项（多选）；给了就忽略 index',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          dir: { type: 'string' },
          saved: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'number' },
                kind: { type: 'string' },
                path: { type: 'string' },
                bytes: { type: 'number' },
              },
            },
          },
        },
        required: ['text', 'dir'],
      },
      render: (_args, value) => textOut(value),
    },
    async execute (args) {
      const post = findPostUrl(String((args && args.url) || ''))
      if (post === null) return { text: '这不像 x.com 的贴子地址', dir: '', saved: [] }
      const listed = await listMedia(post)
      if (listed.ok !== true) return { text: String(listed.message || '取贴子信息失败'), dir: '', saved: [] }
      if (listed.items.length === 0) return { text: listed.note || '这条帖子里没有可下载的媒体', dir: '', saved: [] }

      // 多选优先，其次 index，其次地址里的编号，都没有才是全部。
      const wantIndexes = Array.isArray(args && args.indexes)
        ? args.indexes.map((n) => Number(n)).filter((n) => isFinite(n) && n > 0)
        : []
      let wanted = listed.items
      if (wantIndexes.length > 0) {
        wanted = listed.items.filter((it) => wantIndexes.includes(it.index))
        if (wanted.length === 0) {
          return {
            text: '这条帖子里没有第 ' + wantIndexes.join('、') + ' 项（共 ' + String(listed.items.length) + ' 项）',
            dir: '',
            saved: [],
          }
        }
      } else {
        const single = args && typeof args.index === 'number' && Number.isFinite(args.index)
          ? Math.trunc(args.index)
          : (post.label === '' ? 0 : Number(post.label))
        if (single > 0) {
          const picked = listed.items.filter((it) => it.index === single)
          if (picked.length === 0) {
            return {
              text: '这条帖子里只有 ' + String(listed.items.length) + ' 项，没有第 ' + String(single) + ' 项',
              dir: '',
              saved: [],
            }
          }
          wanted = picked
        }
      }

      const dir = downloadDirFor(downloadRoot(), listed.post)
      try {
        await mkdir(dir, { recursive: true })
      } catch (e) {
        return { text: '建不了目录：' + String((e && e.message) || e), dir, saved: [] }
      }

      const saved = []
      const failed = []
      for (const item of wanted) {
        const bytes = await fetchMedia(item)
        if (bytes.ok !== true) {
          failed.push('#' + String(item.index) + ' ' + String(bytes.why))
          continue
        }
        const target = await uniquePathFor(dir, fileNameFor(listed.post, item))
        try {
          await writeFile(target, bytes.buffer)
          saved.push({ index: item.index, kind: item.kind, path: target, bytes: bytes.buffer.length })
        } catch (e) {
          failed.push('#' + String(item.index) + ' 写盘失败')
        }
      }

      if (saved.length === 0) {
        return { text: '一个都没存下来：' + failed.join('；'), dir, saved: [] }
      }
      const lines = saved.map((s) =>
        '  #' + String(s.index) + '  ' + labelOf(s).padEnd(4, ' ') + '  ' + s.path + '  (' + sizeText(s.bytes) + ')')
      return {
        text: '存好 ' + String(saved.length) + ' 个，在 ' + dir + '\n' + lines.join('\n')
          + (failed.length > 0 ? '\n失败 ' + String(failed.length) + ' 个：' + failed.join('；') : ''),
        dir,
        saved,
      }
    },
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch (e) { /* 服务已经拆了就忽略 */ }
    }
  }
}
