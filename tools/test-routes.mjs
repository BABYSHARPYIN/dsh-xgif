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

/**
 * 等一次下载跑完。
 *
 * /save 现在立刻回 202 + jobId，真正的结果在 /progress 上。测试要像面板那样
 * 轮询，而不是指望 /save 同步给结果。
 */
async function waitJob (jobId, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 120000)
  let last = null
  while (Date.now() < deadline) {
    const r = await fetch(base + '/dsh-xgif/progress' + (jobId === undefined ? '' : '?job=' + String(jobId)))
    last = await r.json()
    if (!last || last.ok !== true) return last
    if (last.job === null || last.finished === true) return last
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return last
}

/**
 * 存一批并等到跑完，返回 { start, job }。
 *
 * 同一时刻只允许一批：上一段测试还没收尾时 /save 会回 409。这里把「等它跑完
 * 再重试一次」写进行为里 —— 那是真实的前端也会遇到的情况，不是测试特例。
 */
async function saveAndWait (body, retried) {
  const r = await fetch(base + '/dsh-xgif/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const start = await r.json()
  if (r.status === 409 && retried !== true) {
    // 等当前那批跑完，再重试
    await waitJob(start.jobId, 180000)
    return saveAndWait(body, true)
  }
  if (r.status !== 202) return { status: r.status, start, job: null }
  const job = await waitJob(start.jobId, 180000)
  return { status: r.status, start, job }
}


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
  check('有 gif', Array.isArray(b.items) && b.items.length >= 5, String(b.items && b.items.length))
  check('缩略图走本机代理', b.items.every((g) => g.thumb === '' || g.thumb.startsWith('/dsh-xgif/thumb?url=')))
  check('dir 指向临时目录', typeof b.dir === 'string' && b.dir.startsWith(dir), b.dir)
  gifs = b.items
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
  const { status, start, job } = await saveAndWait({ url: POST })
  check('立刻回 202 而不是等下载完', status === 202, String(status))
  check('回了任务号', typeof start.jobId === 'number', String(start.jobId))
  check('ok', job && job.ok === true, start.message)
  const saved = job === null ? [] : job.items.filter((r) => r.status === 'done')
  check('全存了', saved.length === gifs.length, String(saved.length) + '/' + String(gifs.length))
  const names = await readdir(dir + '/x-gifs/2130580636994064442')
  check('盘上文件数对', names.length === gifs.length, names.join(','))
  check('文件名是 作者_序号_尺寸.gif', names.every((n) => /^liamAlpha_cn_\d\d_\d+x\d+\.gif$/.test(n)), names.join(','))
  const st = await stat(join(dir, 'x-gifs/2130580636994064442', names[0]))
  check('文件不是空的', st.size > 10 * 1024, String(st.size))
}

console.log('\n[6] 再下一次：不覆盖')
{
  const before = await readdir(dir + '/x-gifs/2130580636994064442')
  const { status } = await saveAndWait({ url: POST })
  check('202', status === 202, String(status))
  const after = await readdir(dir + '/x-gifs/2130580636994064442')
  check('没动老文件', before.every((n) => after.includes(n)))
  check('多了 -2 的新文件', after.length === before.length * 2, String(before.length) + ' -> ' + String(after.length))
  check('新名字带 -2', after.some((n) => /-2\.gif$/.test(n)), after.filter((n) => /-2\.gif$/.test(n)).join(','))
}

console.log('\n[7] 只下第 2 张')
{
  const { status, job } = await saveAndWait({ url: POST + '/video/2' })
  check('202', status === 202, String(status))
  const saved = job === null ? [] : job.items.filter((r) => r.status === 'done')
  check('只存 1 张', saved.length === 1, String(saved.length))
  check('是第 2 张', saved[0] && saved[0].index === 2, String(saved[0] && saved[0].index))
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
  const { status, job } = await saveAndWait({ url: POST + '/video/2', indexes: [1, 3] })
  check('202', status === 202, String(status))
  const saved = job === null ? [] : job.items.filter((r) => r.status === 'done')
  check('只下选中的两项', saved.length === 2, String(saved.length))
  const idx = saved.map((x) => x.index).sort((a, c) => a - c)
  check('下的正是 1 和 3', idx.length === 2 && idx[0] === 1 && idx[1] === 3, idx.join(','))
}

console.log('\n[14] 带编号的地址也能全下（all: true）')
{
  // 面板的「下载全部」发 all:true —— 地址尾部的 /video/2 只是用户粘来的尾巴，
  // 不该把它变成「只下第 2 项」。
  const { status, job } = await saveAndWait({ url: POST + '/video/2', all: true })
  check('202', status === 202, String(status))
  const saved = job === null ? [] : job.items.filter((r) => r.status === 'done')
  check('带编号也全下了', saved.length >= 5, String(saved.length))
  const idx = saved.map((x) => x.index).sort((a, c) => a - c)
  check('是第一到第五项', idx[0] === 1 && idx[idx.length - 1] === 5, idx.join(','))
}

console.log('\n[14b] 空 indexes 仍回退到地址编号')
{
  const { status, job } = await saveAndWait({ url: POST + '/video/2', indexes: [] })
  check('202', status === 202, String(status))
  const saved = job === null ? [] : job.items.filter((r) => r.status === 'done')
  check('只下第 2 项', saved.length === 1, String(saved.length))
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

console.log('\n[15b] /progress 的语义')
{
  const r = await fetch(base + '/dsh-xgif/progress')
  const b = await r.json()
  check('200', r.status === 200, String(r.status))
  check('跑完之后是 finished', b.finished === true, String(b.finished))
  check('带着每一项的最终状态', Array.isArray(b.items) && b.items.length > 0, String(b.items && b.items.length))
  check('每一项都有 status', b.items.every((x) => ['pending', 'running', 'done', 'failed'].includes(x.status)), b.items.map((x) => x.status).join(','))

  // 问一个不存在的任务号：要明确说 stale，别拿当前任务冒充
  const r2 = await fetch(base + '/dsh-xgif/progress?job=999999')
  const b2 = await r2.json()
  check('旧任务号 → stale', b2.stale === true && b2.finished === true, JSON.stringify(b2).slice(0, 100))

  const r3 = await fetch(base + '/dsh-xgif/progress', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  check('POST → 405', r3.status === 405, String(r3.status))
}

console.log('\n[15c] /file 读库里的文件（预览与复制都靠它）')
{
  const postDir = dir + '/x-gifs/2130580636994064442'
  const names = await readdir(postDir)
  const gif = names.filter((n) => /\.gif$/.test(n))[0]
  const q = '?dir=' + encodeURIComponent(postDir) + '&name=' + encodeURIComponent(gif)

  const r = await fetch(base + '/dsh-xgif/file' + q)
  check('200', r.status === 200, String(r.status))
  check('类型是 gif', (r.headers.get('content-type') || '').includes('gif'), r.headers.get('content-type'))
  check('声明支持 Range', (r.headers.get('accept-ranges') || '') === 'bytes')
  const buf = Buffer.from(await r.arrayBuffer())
  check('拿到完整字节', buf.length > 10 * 1024, String(buf.length))
  check('是 GIF89a', buf.slice(0, 6).toString('latin1').startsWith('GIF8'))

  // Range：视频要在面板里拖进度
  const r2 = await fetch(base + '/dsh-xgif/file' + q, { headers: { range: 'bytes=0-999' } })
  check('Range → 206', r2.status === 206, String(r2.status))
  const part = Buffer.from(await r2.arrayBuffer())
  check('Range 只给 1000 字节', part.length === 1000, String(part.length))
  const cr = r2.headers.get('content-range') || ''
  check('带 content-range', /^bytes 0-999\/\d+$/.test(cr), cr)

  // 越界范围要 416
  const r3 = await fetch(base + '/dsh-xgif/file' + q, { headers: { range: 'bytes=99999999-' } })
  check('越界 Range → 416', r3.status === 416, String(r3.status))

  // 白名单
  const r4 = await fetch(base + '/dsh-xgif/file?dir=/etc&name=passwd')
  check('库外目录 → 404', r4.status === 404, String(r4.status))
  const r5 = await fetch(base + '/dsh-xgif/file?dir=' + encodeURIComponent(postDir) + '&name=' + encodeURIComponent('../../etc/passwd'))
  check('文件名带 .. → 404', r5.status === 404, String(r5.status))
  const r6 = await fetch(base + '/dsh-xgif/file?dir=' + encodeURIComponent(postDir) + '&name=nope.gif')
  check('不存在的文件 → 404', r6.status === 404, String(r6.status))
}

console.log('\n[15d] /files 增删改查')
{
  const postDir = dir + '/x-gifs/2130580636994064442'
  const call = async (body) => {
    const r = await fetch(base + '/dsh-xgif/files', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: await r.json() }
  }
  const names = await readdir(postDir)
  const gif = names.filter((n) => /\.gif$/.test(n))[0]
  const stem = gif.replace(/\.gif$/, '')

  // 复制
  const cp = await call({ action: 'copy', dir: postDir, name: gif })
  check('复制 200', cp.status === 200 && cp.body.ok === true, JSON.stringify(cp.body).slice(0, 80))
  const afterCopy = await readdir(postDir)
  check('多了一个副本', afterCopy.length === names.length + 1, String(afterCopy.length))
  check('副本名带 -copy', afterCopy.some((n) => n.includes('-copy')), afterCopy.filter((n) => n.includes('-copy')).join(','))

  // 改名
  const rn = await call({ action: 'rename', dir: postDir, name: gif, to: 'renamed' })
  check('改名 200', rn.status === 200 && rn.body.ok === true, JSON.stringify(rn.body).slice(0, 80))
  check('扩展名被自动补回', rn.body.name === 'renamed.gif', String(rn.body.name))
  check('旧名字没了', (await readdir(postDir)).includes(gif) === false)

  // 改名撞名
  const dup = await call({ action: 'rename', dir: postDir, name: 'renamed.gif', to: 'renamed' })
  check('撞名 → 409', dup.status === 409, String(dup.status))

  // 非法名
  const bad = await call({ action: 'rename', dir: postDir, name: 'renamed.gif', to: '../escape' })
  check('带路径的名字 → 400', bad.status === 400, String(bad.status))

  // 删除单个
  const rm1 = await call({ action: 'delete-file', dir: postDir, name: 'renamed.gif' })
  check('删除 200', rm1.status === 200 && rm1.body.ok === true, JSON.stringify(rm1.body).slice(0, 80))
  check('真的没了', (await readdir(postDir)).includes('renamed.gif') === false)

  // 库外动作一律拒
  const out = await call({ action: 'delete-file', dir: '/etc', name: 'passwd' })
  check('库外 → 403', out.status === 403, String(out.status))

  // 整条贴子删掉
  const rmAll = await call({ action: 'delete-dir', dir: postDir })
  check('删整条 200', rmAll.status === 200 && rmAll.body.ok === true, JSON.stringify(rmAll.body).slice(0, 80))
  check('目录里没有媒体了', (await readdir(postDir).catch(() => [])).filter((n) => /\.(gif|jpg|png|mp4)$/i.test(n)).length === 0)

  // 未知 action 要在目录还在的时候问：目录没了会先撞上 403，测的就变成别的东西了。
  const unknown = await call({ action: 'nope', dir: dir + '/x-gifs' })
  check('未知 action → 400', unknown.status === 400, String(unknown.status))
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
