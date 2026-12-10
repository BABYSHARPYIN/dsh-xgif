/**
 * agent 侧的工具：把 X 贴子里的 GIF 存到本地。
 *
 * 与面板走同一份 xgif.mjs，所以地址解析、域名白名单、文件名规则只有一套。
 * 工具单独写的好处是：用户说「把这个帖子的 gif 存下来」时，不必绕去面板。
 *
 * 刻意不 import `@deepseek-ai/dsh-tools`：它在桌面版 profile 里是 optional peer，
 * 拿不到时整条插件都会激活失败。`ctx.tools.register` 接受的就是普通的定义对象。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findPostUrl, listGifs, fetchGifBytes, downloadDirFor, fileNameFor, uniquePathFor } from '../xgif.mjs'

function downloadRoot () {
  const override = typeof process.env.XGIF_DOWNLOAD_DIR === 'string' ? process.env.XGIF_DOWNLOAD_DIR : ''
  return override !== '' ? override : join(homedir(), 'Downloads')
}

const textOut = (value) => [{ type: 'text', text: String(value.text || '') }]

export function registerTools (ctx) {
  const disposers = []
  const tool = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  tool({
    name: 'xgif_list',
    description: '列出 X（Twitter）贴子里的 GIF：编号、尺寸、下载地址。只读，不下载。'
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
          gifs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'number' },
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
      const listed = await listGifs(post)
      if (listed.ok !== true) return { text: String(listed.message || '取贴子信息失败'), count: 0 }
      if (listed.gifs.length === 0) return { text: listed.note || '这条贴子里没有 GIF', count: 0 }
      const lines = listed.gifs.map((g) => '#' + String(g.index) + '  ' + g.width + '×' + g.height + '  ' + g.url)
      return {
        text: '@' + listed.post.user + ' 这条贴子里有 ' + String(listed.gifs.length) + ' 张 GIF：\n' + lines.join('\n')
          + '\n\n要存到本地就用 xgif_download（不给 index 就全下）。',
        count: listed.gifs.length,
        gifs: listed.gifs.map((g) => ({ index: g.index, width: g.width, height: g.height, url: g.url })),
      }
    },
  })

  tool({
    name: 'xgif_download',
    description: '把 X（Twitter）贴子里的 GIF 存成本地 .gif 文件，默认存到 ~/Downloads/x-gifs/<贴子ID>/ 下，重名不覆盖。'
      + '\n不给 index 就下载这条贴子里的全部 GIF。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '贴子地址；地址里带 /video/2 时默认只下第 2 张' },
        index: { type: 'number', description: '只下第几张（从 1 开始）；省略则按地址里的编号，地址也没编号就全下' },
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
      const listed = await listGifs(post)
      if (listed.ok !== true) return { text: String(listed.message || '取贴子信息失败'), dir: '', saved: [] }
      if (listed.gifs.length === 0) return { text: listed.note || '这条贴子里没有 GIF', dir: '', saved: [] }

      const wantedIndex = args && typeof args.index === 'number' && Number.isFinite(args.index)
        ? Math.trunc(args.index)
        : (post.label === '' ? 0 : Number(post.label))
      let wanted = listed.gifs
      if (wantedIndex > 0) {
        const picked = listed.gifs.filter((g) => g.index === wantedIndex)
        if (picked.length === 0) {
          return {
            text: '这条贴子只有 ' + String(listed.gifs.length) + ' 张 GIF，没有第 ' + String(wantedIndex) + ' 张',
            dir: '',
            saved: [],
          }
        }
        wanted = picked
      }

      const dir = downloadDirFor(downloadRoot(), listed.post)
      try {
        await mkdir(dir, { recursive: true })
      } catch (e) {
        return { text: '建不了目录：' + String((e && e.message) || e), dir, saved: [] }
      }

      const saved = []
      const failed = []
      for (const gif of wanted) {
        const bytes = await fetchGifBytes(gif.url)
        if (bytes.ok !== true) { failed.push('#' + String(gif.index) + ' ' + String(bytes.why)); continue }
        const target = await uniquePathFor(dir, fileNameFor(listed.post, gif))
        try {
          await writeFile(target, bytes.buffer)
          saved.push({ index: gif.index, path: target, bytes: bytes.buffer.length })
        } catch (e) {
          failed.push('#' + String(gif.index) + ' 写盘失败')
        }
      }

      if (saved.length === 0) {
        return { text: '一张都没存下来：' + failed.join('；'), dir, saved: [] }
      }
      const lines = saved.map((s) => '  #' + String(s.index) + '  ' + s.path + '  (' + String(Math.round(s.bytes / 1024)) + ' KB)')
      return {
        text: '存好 ' + String(saved.length) + ' 张，在 ' + dir + '\n' + lines.join('\n')
          + (failed.length > 0 ? '\n失败 ' + String(failed.length) + ' 张：' + failed.join('；') : ''),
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
