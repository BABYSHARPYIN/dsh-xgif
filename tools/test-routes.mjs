/**
 * 端到端：起一个假 ctx，把 index.js 的 apply 跑起来，直接打它的三个路由。
 *
 * 这样测的是真正会装进 DSH 的那份代码（路由注册、跨站拦截、存盘、重名不覆盖），
 * 而不是把逻辑再抄一遍。下载目录指到临时目录，不碰 ~/Downloads。
 */
import { createServer } from 'node:http'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'xgif-e2e-'))
process.env.XGIF_DOWNLOAD_DIR = dir
// 自检不该在屏幕上弹访达窗口。
process.env.XGIF_NO_OPEN = '1'

const { apply } = await import('../index.js')

/** 最小的假 ctx：只提供 webServer.register 和 effect。 */
const routes = new Map()
const watchdogs = []
const ctx = {
  webServer: {
    register (spec) {
      if (routes.has(spec.path)) throw new Error('duplicate route ' + spec.path)
      routes.set(spec.path, spec.handler)
      return () => routes.delete(spec.path)
    },
  },
  effect (fn, label) {
    const dispose = fn()
    watchdogs.push({ label, dispose })
    return dispose
  },
  tools: { register () { return () => {} } },
}

apply(ctx)

const server = createServer((req, res) => {
  const path = (req.url || '').split('?')[0]
  const handler = routes.get(path)
  if (handler === undefined) { res.writeHead(404); res.end('no route'); return }
  handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = 'http://127.0.0.1:' + String(port)

let pass = 0
let fail = 0
function check (name, ok, detail) {
  if (ok) { pass += 1; console.log('  ✓ ' + name) } else { fail += 1; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')) }
}

const POST = 'https://x.com/liamAlpha_cn/status/2130580636994064442'

console.log('\n[1] 路由都注册上了')
for (const p of ['/dsh-xgif/list', '/dsh-xgif/thumb', '/dsh-xgif/save', '/dsh-xgif/recent', '/dsh-xgif/open']) check(p, routes.has(p))

console.log('\n[2] /list 参数校验')
{
  const r = await fetch(base + '/dsh-xgif/list')
  const b = await r.json()
  check('缺 url → 400', r.status === 400, String(r.status))
  check('错误里有话说', typeof b.message === 'string' && b.message.length > 0, b.message)
  const r2 = await fetch(base + '/dsh-xgif/list?url=' + encodeURIComponent('https://x.com/someone'))
  check('不是贴子 → 400', r2.status === 400, String(r2.status))
  const r3 = await fetch(base + '/dsh-xgif/list?url=' + encodeURIComponent(POST), { method: 'POST' })
  check('POST → 405', r3.status === 405, String(r3.status))
}

console.log('\n[3] /list 真取数')
let gifs = []
{
  const r = await fetch(base + '/dsh-xgif/list?url=' + encodeURIComponent(POST))
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('ok', b.ok === true)
  check('作者对', b.post && b.post.user === 'liamAlpha_cn')
  check('有 gif', Array.isArray(b.gifs) && b.gifs.length >= 5, String(b.gifs && b.gifs.length))
  check('缩略图走本机代理', b.gifs.every((g) => g.thumb === '' || g.thumb.startsWith('/dsh-xgif/thumb?url=')))
  check('dir 指向临时目录', typeof b.dir === 'string' && b.dir.startsWith(dir), b.dir)
  gifs = b.gifs
}

console.log('\n[4] /thumb 代理')
{
  const thumbPath = gifs[0] && gifs[0].thumb ? gifs[0].thumb : ''
  if (thumbPath === '') {
    check('有缩略图可测（跳过）', true)
  } else {
    const r = await fetch(base + thumbPath)
    check('200', r.status === 200, String(r.status))
    const ct = r.headers.get('content-type') || ''
    check('是图片', ct.startsWith('image/'), ct)
    const buf = Buffer.from(await r.arrayBuffer())
    check('有内容', buf.length > 1000, String(buf.length))
    const r2 = await fetch(base + '/dsh-xgif/thumb?url=' + encodeURIComponent('https://example.com/a.png'))
    check('白名单外 → 502', r2.status === 502, String(r2.status))
  }
}

console.log('\n[5] /save 全下')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('ok', b.ok === true, b.message)
  check('全存了', Array.isArray(b.saved) && b.saved.length === gifs.length, String(b.saved && b.saved.length) + '/' + String(gifs.length))
  const names = await readdir(dir + '/x-gifs/2130580636994064442')
  check('盘上文件数对', names.length === gifs.length, names.join(','))
  check('文件名是 作者_序号_尺寸.gif', names.every((n) => /^liamAlpha_cn_\d\d_\d+x\d+\.gif$/.test(n)), names.join(','))
  const st = await stat(join(dir, 'x-gifs/2130580636994064442', names[0]))
  check('文件不是空的', st.size > 10 * 1024, String(st.size))
}

console.log('\n[6] 再下一次：不覆盖')
{
  const before = await readdir(dir + '/x-gifs/2130580636994064442')
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  const after = await readdir(dir + '/x-gifs/2130580636994064442')
  check('没动老文件', before.every((n) => after.includes(n)))
  check('多了 -2 的新文件', after.length === before.length * 2, String(before.length) + ' -> ' + String(after.length))
  check('新名字带 -2', after.some((n) => /-2\.gif$/.test(n)), after.filter((n) => /-2\.gif$/.test(n)).join(','))
}

console.log('\n[7] 只下第 2 张')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST + '/video/2' }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('只存 1 张', Array.isArray(b.saved) && b.saved.length === 1, String(b.saved && b.saved.length))
  check('是第 2 张', b.saved[0] && b.saved[0].index === 2, String(b.saved[0] && b.saved[0].index))
}

console.log('\n[8] 越界编号')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST + '/video/99' }),
  })
  const b = await r.json()
  check('404', r.status === 404, String(r.status))
  check('说清楚了', /只有 \d+ 项/.test(String(b.message)), b.message)
}

console.log('\n[9] 跨站与格式')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ url: POST }),
  })
  check('跨站 → 403', r.status === 403, String(r.status))
  const r2 = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ url: POST }),
  })
  check('非 JSON → 415', r2.status === 415, String(r2.status))
  const r3 = await fetch(base + '/dsh-xgif/save', { method: 'GET' })
  check('GET → 405', r3.status === 405, String(r3.status))
}

console.log('\n[10] /recent 按时间倒序')
{
  const r = await fetch(base + '/dsh-xgif/recent')
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('ok', b.ok === true)
  check('root 指向临时目录下的 x-gifs', typeof b.root === 'string' && b.root === dir + '/x-gifs', b.root)
  check('有一条记录（前面下过的那个贴子）', Array.isArray(b.items) && b.items.length >= 1, String(b.items && b.items.length))
  const first = b.items && b.items[0]
  check('记录里有贴子 ID', first !== undefined && first.postId === '2130580636994064442', first && first.postId)
  check('记录了张数和总大小', first !== undefined && first.count >= 1 && first.bytes > 0, first && (String(first.count) + ' 张 / ' + String(first.bytes)))
  check('记录了时间戳', first !== undefined && typeof first.at === 'number' && first.at > 0)
  const ats = (b.items || []).map((i) => i.at)
  check('按时间倒序', ats.every((v, i) => i === 0 || ats[i - 1] >= v), ats.join(','))
}

console.log('\n[11] /recent 在空目录下也是 200')
{
  const empty = await mkdtemp(join(tmpdir(), 'xgif-empty-'))
  const savedRoot = process.env.XGIF_DOWNLOAD_DIR
  process.env.XGIF_DOWNLOAD_DIR = empty
  const r = await fetch(base + '/dsh-xgif/recent')
  const b = await r.json()
  process.env.XGIF_DOWNLOAD_DIR = savedRoot
  check('200', r.status === 200, String(r.status))
  check('不是错误，只是空列表', b.ok === true && Array.isArray(b.items) && b.items.length === 0, JSON.stringify(b).slice(0, 120))
  check('标了 missing', b.missing === true)
  await rm(empty, { recursive: true, force: true })
}

console.log('\n[12] /open 只开库目录里的东西')
{
  const r = await fetch(base + '/dsh-xgif/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: dir + '/x-gifs/2130580636994064442' }),
  })
  const b = await r.json()
  check('库目录里的可以打开', r.status === 200 && b.ok === true, String(r.status) + ' ' + String(b.message || ''))
  check('回显打开的路径', typeof b.opened === 'string' && b.opened.includes('2130580636994064442'), b.opened)
  check('干跑时报告未真的弹窗', b.launched === false, String(b.launched))

  const r2 = await fetch(base + '/dsh-xgif/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: '/etc' }),
  })
  check('库目录外 → 403', r2.status === 403, String(r2.status))

  const r3 = await fetch(base + '/dsh-xgif/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: dir + '/x-gifs/2130580636994064442', file: '../../../etc/passwd' }),
  })
  check('文件名里带 .. → 403', r3.status === 403, String(r3.status))

  const r4 = await fetch(base + '/dsh-xgif/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  check('缺 dir → 400', r4.status === 400, String(r4.status))

  const r5 = await fetch(base + '/dsh-xgif/open', { method: 'GET' })
  check('GET → 405', r5.status === 405, String(r5.status))

  const r6 = await fetch(base + '/dsh-xgif/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ dir: dir + '/x-gifs/2130580636994064442' }),
  })
  check('跨站 → 403', r6.status === 403, String(r6.status))
}

console.log('\n[13] 多选：indexes 覆盖地址里的编号')
{
  // 地址带 /video/2，但同时给了 indexes —— 应该按 indexes 下，而不是只下第 2 项。
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST + '/video/2', indexes: [1, 3] }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('只下选中的两项', Array.isArray(b.saved) && b.saved.length === 2, String(b.saved && b.saved.length))
  const idx = (b.saved || []).map((x) => x.index).sort((a, c) => a - c)
  check('下的正是 1 和 3', idx.length === 2 && idx[0] === 1 && idx[1] === 3, idx.join(','))
}

console.log('\n[14] 带编号的地址也能全下（all: true）')
{
  // 面板的「下载全部」发 all:true —— 地址尾部的 /video/2 只是用户粘来的尾巴，
  // 不该把它变成「只下第 2 项」。
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST + '/video/2', all: true }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('带编号也全下了', Array.isArray(b.saved) && b.saved.length >= 5, String(b.saved && b.saved.length))
  const idx = (b.saved || []).map((x) => x.index).sort((a, c) => a - c)
  check('是第一到第五项', idx[0] === 1 && idx[idx.length - 1] === 5, idx.join(','))
}

console.log('\n[14b] 空 indexes 仍回退到地址编号')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST + '/video/2', indexes: [] }),
  })
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('只下第 2 项', Array.isArray(b.saved) && b.saved.length === 1, String(b.saved && b.saved.length))
}

console.log('\n[15] 越界的多选')
{
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: POST, indexes: [97, 98] }),
  })
  const b = await r.json()
  check('404', r.status === 404, String(r.status))
  check('说清楚没有这几项', /没有第 97/.test(String(b.message)), b.message)
}

console.log('\n[16] 拆掉之后路由清空')
{
  for (const w of watchdogs) { if (w.label.includes('routes')) w.dispose() }
  check('路由已注销', routes.size === 0, String(routes.size))
}

server.close()
await rm(dir, { recursive: true, force: true })
console.log('\n结果：' + String(pass) + ' 通过，' + String(fail) + ' 失败')
process.exit(fail === 0 ? 0 : 1)
