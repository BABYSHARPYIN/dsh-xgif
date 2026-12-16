#!/usr/bin/env node
/**
 * 在假壳子里渲染浏览器半端，断言面板的形状。
 *
 * Web GUI 对外部客户端回 401，所以面板的 DOM 没法从 HTTP 那边看。这里用一套
 * 极小的 hooks 运行时把真 bundle 跑起来：证明 factory 能加载、两个槽位都注册了、
 * 输入框和按钮在、读出来的列表渲染成格子、点下载会发 POST、失败时是文字而不是破图。
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const HERE = new URL('.', import.meta.url)
const src = readFileSync(new URL('../client/client.js', HERE), 'utf8')
let loaded = null

let stack = [{ cells: [], cursor: 0 }]
let dirty = false
function currentNode () { return stack[stack.length - 1] }
function setDirty () { dirty = true; for (const f of stack) f.dirty = true }

const React = {
  createElement: (t, p, ...k) => {
    const props = p || {}
    const kids = k.flat(Infinity)
    if (typeof t === 'function') {
      const parent = currentNode()
      const slot = parent.cursor++
      parent.children = parent.children || new Map()
      let inst = parent.children.get(slot)
      if (inst === undefined || inst.type !== t) { inst = { type: t, cells: [], cursor: 0 }; parent.children.set(slot, inst) }
      stack.push(inst)
      inst.cursor = 0
      try { return t(Object.assign({}, props, { children: kids })) } finally { stack.pop() }
    }
    return { type: t, props, kids }
  },
  useState: (init) => {
    const inst = currentNode()
    const i = inst.cursor++
    if (!(i in inst.cells)) inst.cells[i] = typeof init === 'function' ? init() : init
    return [inst.cells[i], (next) => {
      const value = typeof next === 'function' ? next(inst.cells[i]) : next
      if (value !== inst.cells[i]) { inst.cells[i] = value; setDirty() }
    }]
  },
  useEffect: (fn) => { try { fn() } catch (e) { /* 假 DOM 跑不了所有 effect */ } },
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useRef: (v) => ({ current: v }),
}

// 三种媒体都放进来：多选、类型徽标、「照片用图片本体当封面」都得覆盖。
const LIST = {
  ok: true,
  post: { user: 'liamAlpha_cn', id: '2130580636994064442', text: '还有新的吗？发给我我要都存起来！', url: 'https://x.com/liamAlpha_cn/status/2130580636994064442', createdAt: '' },
  items: [
    { index: 1, id: 'HZFXvG6bMAAHuIx', kind: 'gif', ext: 'gif', width: 330, height: 330, url: 'https://gif.fxtwitter.com/tweet_video/HZFXvG6bMAAHuIx.gif', thumb: '/dsh-xgif/thumb?url=a' },
    { index: 2, id: 'HZFXwE7acAAUmVD', kind: 'photo', ext: 'jpg', width: 1200, height: 800, url: 'https://pbs.twimg.com/media/GPxxx.jpg', thumb: '' },
    { index: 3, id: '1870478510960259074', kind: 'video', ext: 'mp4', width: 1280, height: 720, url: 'https://video.twimg.com/ext/v.mp4', thumb: '/dsh-xgif/thumb?url=b' },
  ],
  note: '',
  video: { ok: true, via: '127.0.0.1:10808' },
  dir: '/Users/x/Downloads/x-gifs/2130580636994064442',
}
const NOW = Date.now()
const SAVED = { ok: true, started: true, jobId: 7, total: 3, dir: LIST.dir, post: LIST.post, concurrency: 4 }
const PROGRESS = {
  ok: true,
  job: '7',
  dir: LIST.dir,
  post: LIST.post,
  total: 3,
  done: 2,
  failed: 1,
  running: 0,
  bytesDone: 4096,
  finished: true,
  message: '存下 2 个，1 个失败',
  startedAt: NOW - 3000,
  finishedAt: NOW,
  items: [
    { index: 1, kind: 'gif', status: 'done', bytes: 2048, got: 2048, total: 2048, resumed: false, path: '/a.gif', message: '' },
    { index: 2, kind: 'photo', status: 'done', bytes: 2048, got: 2048, total: 2048, resumed: true, path: '/b.jpg', message: '' },
    { index: 3, kind: 'video', status: 'failed', bytes: 0, got: 0, total: 0, resumed: false, path: '', message: 'too-large' },
  ],
}
const PROGRESS_LIVE = {
  ...PROGRESS,
  done: 1,
  failed: 0,
  running: 1,
  finished: false,
  message: '',
  items: [
    { index: 1, kind: 'gif', status: 'done', bytes: 2048, got: 2048, total: 2048, resumed: false, path: '/a.gif', message: '' },
    { index: 2, kind: 'photo', status: 'running', bytes: 0, got: 1024, total: 2048, resumed: false, path: '', message: '' },
    { index: 3, kind: 'video', status: 'pending', bytes: 0, got: 0, total: 0, resumed: false, path: '', message: '' },
  ],
}
const RECENT = {
  ok: true,
  root: '/Users/x/Downloads/x-gifs',
  missing: false,
  items: [
    {
      dir: '/Users/x/Downloads/x-gifs/2130580636994064442',
      postId: '2130580636994064442',
      count: 5,
      bytes: 6.9 * 1024 * 1024,
      at: NOW - 30 * 1000,
      files: [
        { name: 'a_01_330x330.gif', kind: 'gif', size: 1024 * 1024, at: NOW - 30 * 1000, url: '/dsh-xgif/file?dir=d&name=a_01_330x330.gif' },
        { name: 'a_02_1200x800.jpg', kind: 'photo', size: 200 * 1024, at: NOW - 60 * 1000, url: '/dsh-xgif/file?dir=d&name=a_02_1200x800.jpg' },
        { name: 'a_03_1280x720.mp4', kind: 'video', size: 4 * 1024 * 1024, at: NOW - 90 * 1000, url: '/dsh-xgif/file?dir=d&name=a_03_1280x720.mp4' },
      ],
    },
    { dir: '/Users/x/Downloads/x-gifs/2111111111111111111', postId: '2111111111111111111', count: 2, bytes: 800 * 1024, at: NOW - 26 * 60 * 60 * 1000, files: [
      { name: 'v_01_720x1280.mp4', kind: 'video', size: 700 * 1024, at: NOW - 26 * 60 * 60 * 1000, url: '/dsh-xgif/file?dir=d&name=v_01_720x1280.mp4' },
    ] },
    { dir: '/Users/x/Downloads/x-gifs/2000000000000000000', postId: '2000000000000000000', count: 1, bytes: 512 * 1024, at: NOW - 40 * 24 * 60 * 60 * 1000, files: [] },
  ],
}

const calls = []
/** 'live' 时 /progress 回一个还在跑的任务，用来验进度条与格子状态。 */
let progressMode = 'done'
let mutateFiles = false
const initialFiles = RECENT.items[0].files.slice()
const sb = {
  window: { __ModuleLoader__: { load: (m) => { loaded = m } } },
  document: {
    createElement: () => ({ setAttribute () {}, appendChild () {}, dataset: {}, style: {} }),
    head: { appendChild () {} },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener () {}, removeEventListener () {},
  },
  fetch: async (url, init) => {
    calls.push({ url: String(url), init })
    const s = String(url)
    if (mutateFiles && s === '/dsh-xgif/files') {
      const action = JSON.parse(init.body)
      if (action.action === 'delete-file') RECENT.items[0].files = RECENT.items[0].files.filter(f => f.name !== action.name)
      if (action.action === 'rename') RECENT.items[0].files = RECENT.items[0].files.map(f => f.name === action.name ? { ...f, name: 'renamed.gif' } : f)
      return { ok:true, status:200, json:async()=>({ok:true,name:'renamed.gif'}) }
    }
    const body = s.indexOf('/save') >= 0 ? SAVED
      : s.indexOf('/progress') >= 0 ? (progressMode === 'live' ? PROGRESS_LIVE : PROGRESS)
        : s.indexOf('/recent') >= 0 ? RECENT
          : s.indexOf('/open') >= 0 ? { ok: true, opened: '/Users/x/Downloads/x-gifs/2130580636994064442' }
            : s.indexOf('/files') >= 0 ? { ok: true, name: 'x-copy.gif' }
              : LIST
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  },
  console, setTimeout, clearTimeout, URL, URLSearchParams, encodeURIComponent, Promise, Date, Number, String, Array, Object, JSON, Math, Error,
}

vm.createContext(sb)
vm.runInContext(src, sb)
const mod = loaded.factory((s) => { if (s === 'react') return React; throw new Error('unexpected require: ' + s) })

const failures = []
function check (label, value, detail) {
  console.log((value ? ' ok   ' : ' FAIL ') + label + (detail === undefined ? '' : ' — ' + detail))
  if (!value) failures.push(label)
}

check('bundle 注册了模块', loaded !== null && loaded.id === 'dsh-xgif', loaded && loaded.id)
check('factory 导出 apply 和 inject', typeof mod.apply === 'function' && Array.isArray(mod.inject), String(mod.inject))

const regs = []
// locale 桩：只认 zh，键回显成值 —— 断言只关心"文案来自字典"和形状。
let ZH = null
const localeStub = {
  register: (ns, dicts) => { ZH = dicts.zh; return () => {} },
  bind: () => (key) => (ZH !== null && key in ZH ? ZH[key] : key),
  getLocale: () => ({ id: 'zh' }),
  subscribe: () => () => {},
}
mod.apply({
  effect: (f) => { f() },
  slots: { inject: (n, cb) => cb(), register: (d, c) => { regs.push({ d, c }); return () => {} } },
  locale: localeStub,
})
check('注册了中文字典', ZH !== null && typeof ZH === 'object' && 'title' in ZH, ZH === null ? 'null' : String(Object.keys(ZH).length))
const names = regs.map((r) => r.d.name)
check('两个槽位都注册了', names.includes('main') && names.includes('sidebar.panellist'), names.join(', '))
const entry = regs.find((r) => r.d.name === 'sidebar.panellist')
check('侧边栏条目有 id 和 order', entry !== undefined && entry.d.id === 'dsh-xgif' && typeof entry.d.order === 'number', entry && (entry.d.id + '@' + entry.d.order))
// label 是个取值函数，跟随界面语言；面板标题也来自同一份字典。
const labelText = entry !== undefined && typeof entry.d.label === 'function' ? entry.d.label() : entry && entry.d.label
check('侧边栏标签走字典', labelText === 'X GIF', String(labelText))
check('main 的 key 和侧边栏 id 对得上', regs.find((r) => r.d.name === 'main').d.key === entry.d.id)

const View = regs.find((r) => r.d.name === 'main').c
let tree = null
async function settle (rounds) {
  for (let i = 0; i < (rounds || 25); i++) {
    dirty = false
    tree = View({})
    stack[0].cursor = 0
    // 必须让出事件循环：setState 是在 fetch 的 then 里发生的，同步重渲染看不到它。
    await new Promise((r) => setTimeout(r, 5))
    if (!dirty && i > 2) return
  }
}
function walk (n, v) { if (!n || typeof n !== 'object') return; v(n); (n.kids || []).forEach((k) => walk(k, v)) }
function findAll (pred) { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n) }); return out }
function descendants (root, pred) { const out = []; walk(root, (n) => { if (pred(n)) out.push(n) }); return out }
/** 按类名找：`dsxxg-cell dsxxg-cell-on` 这种带多个类的也要匹到。 */
function byClass (cls) {
  return findAll((n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).includes(cls)
  })
}
function textOf (n) { return JSON.stringify(n.kids || []) }

await settle()
check('初始就渲染了面板', byClass('dsxxg-root').length === 1)
const inputs = findAll((n) => n.type === 'input')
check('有一个地址输入框', inputs.length === 1, String(inputs.length))
check('输入框有 placeholder', inputs[0] && typeof inputs[0].props.placeholder === 'string' && inputs[0].props.placeholder.includes('status/'), inputs[0] && inputs[0].props.placeholder)
const buttons0 = findAll((n) => n.type === 'button')
check('初始就有一个「读一下」按钮', buttons0.filter((b) => textOf(b).includes('读一下')).length === 1, String(buttons0.length))
check('有「下载」和「已下载」两个分段', buttons0.filter((b) => { const t = textOf(b); return t.includes('下载') }).length === 2, String(buttons0.length))
check('初始提示了 /video 编号的规则', JSON.stringify(tree).includes('/video'))

// 输入一条贴子地址并点「读一下」
inputs[0].props.onChange({ target: { value: 'https://x.com/liamAlpha_cn/status/2130580636994064442' } })
await settle()
const afterType = findAll((n) => n.type === 'input')[0]
check('输入框收下了地址', afterType.props.value.includes('2130580636994064442'), afterType.props.value)
const readBtn = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('读一下'))[0]
check('能点「读一下」', readBtn !== undefined)
readBtn.props.onClick()
await settle(40)
check('读列表时发出了 /dsh-xgif/list 请求', calls.some((c) => c.url.startsWith('/dsh-xgif/list?url=')), calls.map((c) => c.url.slice(0, 32)).join(' | '))
check('请求里带着编码后的地址', calls.some((c) => c.url.includes(encodeURIComponent('https://x.com/liamAlpha_cn/status/2130580636994064442'))))

check('列表渲染成格子', byClass('dsxxg-cell').length === 3, String(byClass('dsxxg-cell').length))
check('有封面的格子用 <img>', findAll((n) => n.type === 'img').length === 2, String(findAll((n) => n.type === 'img').length))
check('没有封面的格子是文字占位', byClass('dsxxg-shot-empty').length === 1 && textOf(byClass('dsxxg-shot-empty')[0]).includes('无预览'))
check('每格都标了编号', JSON.stringify(tree).includes('#1') && JSON.stringify(tree).includes('#2') && JSON.stringify(tree).includes('#3'))
check('标了尺寸', JSON.stringify(tree).includes('330×330'))
check('显示了作者', JSON.stringify(tree).includes('@liamAlpha_cn'))
check('显示了贴子正文', JSON.stringify(tree).includes('还有新的吗'))
check('显示了保存目录', JSON.stringify(tree).includes(LIST.dir))
check('有「下载所选」按钮', findAll((n) => n.type === 'button').some((b) => textOf(b).includes('下载所选')))
check('有「全选/取消全选」按钮', findAll((n) => n.type === 'button').some((b) => { const x = textOf(b); return x.includes('全选') || x.includes('取消全选') }))
check('有「再贴一条」按钮', findAll((n) => n.type === 'button').some((b) => textOf(b).includes('再贴一条')))
check('每格都有勾选圈', byClass('dsxxg-check').length === 3, String(byClass('dsxxg-check').length))
check('每格标了媒体类型', byClass('dsxxg-kind').length === 3, String(byClass('dsxxg-kind').length))
check('一进来就全选', byClass('dsxxg-cell-on').length === 3, String(byClass('dsxxg-cell-on').length))

// 全选状态下点「下载所选」应该发 all:true —— 这样带 /video/2 的地址也真的全下
calls.length = 0
const saveAll = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('下载所选'))[0]
saveAll.props.onClick()
await settle(40)
const postSave = calls.filter((c) => c.url === '/dsh-xgif/save')[0]
check('下载发出了 POST', postSave !== undefined && postSave.init && postSave.init.method === 'POST')
check('下载带 JSON content-type', postSave !== undefined && postSave.init.headers['content-type'] === 'application/json')
check('全选时发 all:true', postSave !== undefined && JSON.parse(postSave.init.body).all === true, postSave && postSave.init.body)
check('全选时不发 indexes', postSave !== undefined && JSON.parse(postSave.init.body).indexes === undefined)
// /save 只回「开始了」，结果靠 /progress。轮询要能收尾并报出数量。
check('开始后去问了进度', calls.some((c) => c.url.startsWith('/dsh-xgif/progress')), '')
await settle(40)
check('轮询收尾后报了数量（2 个成功）', JSON.stringify(tree).includes('存好 2'), JSON.stringify(tree).slice(0, 200))
check('进度条显示已完成', JSON.stringify(tree).includes('下载完成'))

// 取消一格之后再点，应该发 indexes
calls.length = 0
const secondCell = byClass('dsxxg-cell')[1]
secondCell.props.onClick()
await settle(20)
check('点格子会取消选中', byClass('dsxxg-cell-on').length === 2, String(byClass('dsxxg-cell-on').length))
const saveSome = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('下载所选'))[0]
saveSome.props.onClick()
await settle(40)
const multi = calls.filter((c) => c.url === '/dsh-xgif/save')[0]
check('部分选中时发 indexes', multi !== undefined && Array.isArray(JSON.parse(multi.init.body).indexes), multi && multi.init.body)
const picked = multi === undefined ? [] : JSON.parse(multi.init.body).indexes
check('发的是剩下那两个', picked.length === 2 && picked.includes(1) && picked.includes(3), picked.join(','))

// 「全选」按钮能把选择补回来
const pickAll = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('全选') && !textOf(b).includes('取消'))[0]
pickAll.props.onClick()
await settle(20)
check('「全选」能补回全部', byClass('dsxxg-cell-on').length === 3, String(byClass('dsxxg-cell-on').length))

// 封面坏了要退成文字，而不是留个破图
const img = findAll((n) => n.type === 'img')[0]
if (img !== undefined) {
  img.props.onError({ currentTarget: { style: {} } })
  await settle(20)
  check('封面失败后退成占位', byClass('dsxxg-shot-empty').length === 2, String(byClass('dsxxg-shot-empty').length))
}

// 没有 GIF 的贴子要明说，而不是给一片空白和亮着的「下载全部」
// 先把正常数据存一份：这个用例会把它清空，后面的用例还要用。
const FULL_ITEMS = LIST.items.slice()
const FULL_NOTE = LIST.note
LIST.items = []
LIST.note = ''
{
  const view = regs.find((r) => r.d.name === 'main')
  const freshView = view.c
  stack = [{ cells: [], cursor: 0 }]
  dirty = false
  tree = freshView({})
  // 一路把地址填进去、读回来
  for (let i = 0; i < 5; i++) {
    const inp = findAll((n) => n.type === 'input')[0]
    if (inp !== undefined) inp.props.onChange({ target: { value: 'https://x.com/liamAlpha_cn/status/2130580636994064442' } })
    await settle(6)
  }
  const read = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('读一下'))[0]
  if (read !== undefined) { read.props.onClick(); await settle(30) }
  check('空贴子明说「没有媒体」', JSON.stringify(tree).includes('这条贴子里没有可下载媒体'))
  const allBtn = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('下载所选'))[0]
  check('空贴子的「下载所选」是禁用的', allBtn !== undefined && allBtn.props.disabled === true, allBtn && String(allBtn.props.disabled))
  check('空贴子不渲染格子', byClass('dsxxg-cell').length === 0, String(byClass('dsxxg-cell').length))
  // 恢复，后面的用例还要用这份数据
  LIST.items = FULL_ITEMS
  LIST.note = FULL_NOTE
}

// ── 已下载：按时间倒序、分组，并能一键打开 ───────────────────────
{
  stack = [{ cells: [], cursor: 0 }]
  dirty = false
  tree = regs.find((r) => r.d.name === 'main').c({})
  await settle(12)
  const ownTab = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('已下载'))[0]
  check('有「已下载」分段', ownTab !== undefined)
  ownTab.props.onClick()
  await settle(12)

  const rows = byClass('dsxxg-item')
  check('三条记录都列出来了', rows.length === 3, String(rows.length))
  const ids = rows.map((r) => { const m = JSON.stringify(r).match(/贴子 (\d{19})/); return m === null ? '' : m[1] })
  check('最新的在最上面', ids[0] === '2130580636994064442', ids.join(','))
  check('最旧的在最下面', ids[2] === '2000000000000000000', ids.join(','))
  check('按今天/昨天/更早分组', JSON.stringify(tree).includes('今天') && JSON.stringify(tree).includes('昨天') && JSON.stringify(tree).includes('更早'))
  check('显示了相对时间', JSON.stringify(tree).includes('刚刚') || JSON.stringify(tree).includes('今天'))
  check('显示了张数', JSON.stringify(tree).includes('5 张'))
  check('显示了总大小', JSON.stringify(tree).includes('MB') || JSON.stringify(tree).includes('KB'))

  // Gallery first: browsing must not be forced into an inspector.
  check('切到已下载先显示画廊而非自动预览', byClass('dsxxg-gallery').length === 1 && byClass('dsxxg-detail-inner').length === 0)
  check('画廊集合有可访问的贴子标签', rows.every(r => typeof r.props['aria-label'] === 'string' && r.props['aria-label'].includes('贴子')))

  // 纯视频集合没有图片可当封面；用浏览器自己解码的第一帧，而不是永远只显示文字。
  const videoCover = byClass('dsxxg-item-cover').find(c => descendants(c, n => n.type === 'video').length > 0)
  check('纯视频集合的封面用视频帧而非固定占位', videoCover !== undefined)
  const coverVideo = videoCover === undefined ? undefined : descendants(videoCover, n => n.type === 'video')[0]
  if (coverVideo !== undefined) {
    const p = coverVideo.props
    check('视频封面只预读元数据且静音无声', p.preload === 'metadata' && p.muted === true && p.playsInline === true)
    check('视频封面是装饰性元素，不抢键盘与朗读焦点', p.tabIndex === -1 && p['aria-hidden'] === 'true' && !p.controls)
    check('视频封面走 Host 文件路由并请求首帧', typeof p.src === 'string' && p.src.startsWith('/dsh-xgif/file?dir=') && p.src.includes('#t=0.001'), p.src)
    if (typeof p.onError === 'function') { p.onError(); await settle(8) }
    const videoCoverAfter = byClass('dsxxg-item-cover').find(c => textOf(c).includes('贴子') === false && descendants(c, n => n.props && n.props.className === 'dsxxg-item-play').length === 1)
    check('视频封面解码失败后退回文字占位', videoCoverAfter !== undefined && descendants(videoCoverAfter, n => n.type === 'video').length === 0)
  }

  // Open a collection; the mounted gallery is hidden to retain its scroll.
  calls.length = 0
  const item = byClass('dsxxg-item')[0]
  item.props.onClick()
  await settle(20)
  check('预览时画廊隐藏而非挤成侧栏', byClass('dsxxg-gallery')[0]?.props.hidden === true && byClass('dsxxg-cols').length === 0)
  const back = findAll(n => n.props && n.props.id === 'dsxxg-back')[0]
  check('预览提供返回画廊按钮', back !== undefined)
  if (back) { back.props.onClick(); await settle(12) }
  check('返回画廊清除预览并恢复集合', byClass('dsxxg-detail-inner').length === 0 && byClass('dsxxg-gallery')[0]?.props.hidden !== true)
  byClass('dsxxg-item')[0].props.onClick()
  await settle(12)
  const detail = byClass('dsxxg-detail')[0]
  if (detail?.props.onKeyDown) detail.props.onKeyDown({ key:'Escape', target:{tagName:'DIV'}, preventDefault() {} })
  await settle(12)
  check('Escape 返回画廊', byClass('dsxxg-detail-inner').length === 0)

  // Reopen for the existing media/file safety assertions.
  byClass('dsxxg-item')[0].props.onClick()
  await settle(20)
  check('点一条出详情', byClass('dsxxg-detail-inner').length === 1, String(byClass('dsxxg-detail-inner').length))
  check('详情里有预览台', byClass('dsxxg-stage').length === 1)
  check('预览台里是媒体元素', findAll((n) => n.type === 'img' || n.type === 'video').length > 0)
  check('详情里有复制/改名/删除', JSON.stringify(tree).includes('复制') && JSON.stringify(tree).includes('改名') && JSON.stringify(tree).includes('删除'))
  check('次要操作收进原生更多操作披露', findAll(n => n.type === 'details' && n.props.className === 'dsxxg-more').length === 1)
  const menu = byClass('dsxxg-more-actions')[0]
  let summaryFocused = false
  const menuDetails = { open: true, querySelector: () => ({ focus: () => { summaryFocused = true } }) }
  if (menu.props.onClick) menu.props.onClick({ target: { closest: selector => selector === 'button' ? {} : menuDetails } })
  check('选中更多操作后关闭菜单并恢复稳定焦点', menuDetails.open === false && summaryFocused)
  const more = byClass('dsxxg-more')[0]
  let stopped = false
  menuDetails.open = true
  if (more.props.onKeyDown) more.props.onKeyDown({ key: 'Escape', currentTarget: menuDetails, preventDefault() {}, stopPropagation() { stopped = true } })
  check('Escape 关闭更多菜单但不退出预览', !menuDetails.open && stopped && byClass('dsxxg-detail-inner').length === 1)
  stopped = false
  more.props.onKeyDown({ key: 'Escape', currentTarget: menuDetails, preventDefault() {}, stopPropagation() { stopped = true } })
  check('已关闭菜单不吞掉返回画廊的 Escape', !stopped)
  check('当前文件缩略图有可访问标签和选中状态', findAll(n => n.type === 'button' && n.props['aria-pressed'] === true && n.props['aria-label']).length >= 1)

  findAll(n => n.type === 'button' && textOf(n) === '["改名"]')[0].props.onClick()
  await settle(10)
  byClass('dsxxg-tile')[1].props.onClick()
  await settle(10)
  byClass('dsxxg-detail')[0].props.onKeyDown({ key: 'Escape', target: { tagName: 'BUTTON' }, preventDefault() {} })
  await settle(10)
  check('改名中切换媒体后 Escape 仍返回画廊', byClass('dsxxg-detail-inner').length === 0)
  byClass('dsxxg-item')[0].props.onClick()
  await settle(10)

  // 删除不能在第一下点击时发请求；取消和确认必须是独立动作。
  const fileRequests = () => calls.filter(c => c.url === '/dsh-xgif/files')
  calls.length = 0
  findAll(n => n.type === 'button' && textOf(n) === '["删除"]')[0].props.onClick()
  await settle(8)
  check('删除文件先展示确认框', findAll(n => n.props && n.props.role === 'alertdialog').length === 1)
  check('打开删除确认没有写请求', fileRequests().length === 0)
  check('React boolean inert 在确认期间禁用背景', byClass('dsxxg-wrap')[0].props.inert === true)
  const cancelDelete = findAll(n => n.type === 'button' && textOf(n) === '["取消"]')[0]
  if (cancelDelete) { cancelDelete.props.onClick(); await settle(8) }
  check('取消删除不发请求并关闭确认框', fileRequests().length === 0 && findAll(n => n.props && n.props.role === 'alertdialog').length === 0)
  findAll(n => n.type === 'button' && textOf(n) === '["删除"]')[0].props.onClick()
  await settle(8)
  const confirmFile = findAll(n => n.type === 'button' && n.props['data-confirm-delete'] === true)[0]
  mutateFiles = true
  if (confirmFile) { confirmFile.props.onClick(); await settle(12) }
  check('确认后才删除指定文件', fileRequests().length === 1 && JSON.parse(fileRequests()[0].init.body).action === 'delete-file')
  check('删除当前文件后预览选中剩余文件', textOf(byClass('dsxxg-detail-file')[0]).includes('a_02_1200x800.jpg'))
  mutateFiles = false
  RECENT.items[0].files = initialFiles.slice()
  calls.length = 0
  findAll(n => n.type === 'button' && textOf(n).includes('删掉这条贴子'))[0].props.onClick()
  await settle(8)
  check('删除整帖也需确认且显示文件数', findAll(n => n.props && n.props.role === 'alertdialog').length === 1 && textOf(tree).includes('5'))
  check('整帖确认前不发请求', fileRequests().length === 0)
  const confirmPost = findAll(n => n.type === 'button' && n.props['data-confirm-delete'] === true)[0]
  if (confirmPost) { confirmPost.props.onClick(); await settle(12) }
  check('确认后才删除整帖', fileRequests().length === 1 && JSON.parse(fileRequests()[0].init.body).action === 'delete-dir')
  byClass('dsxxg-item')[0].props.onClick()
  await settle(10)
  calls.length = 0
  const copyMedia = findAll(n => n.type === 'button' && textOf(n) === '["复制"]')[0]
  if (copyMedia) { copyMedia.props.onClick(); await settle(10) }
  check('复制媒体调用原生文件剪贴板', fileRequests().some(c => JSON.parse(c.init.body).action === 'clipboard-file'))
  check('复制成功提示来自已翻译的字典', !textOf(tree).includes('copiedReal') && textOf(tree).includes('已复制文件'))
  check('点一条不弹访达', calls.filter((c) => c.url === '/dsh-xgif/open').length === 0)
  check('详情里有这一条的文件格', byClass('dsxxg-tile').length === 3, String(byClass('dsxxg-tile').length))
  const videoTile = byClass('dsxxg-tile').find(tile => descendants(tile, n => n.type === 'video').length > 0)
  check('同帖视频缩略格显示视频首帧', videoTile !== undefined)
  if (videoTile !== undefined) {
    const frame = descendants(videoTile, n => n.type === 'video')[0]
    check('缩略条视频帧同样静音预读且不抢焦点', frame.props.preload === 'metadata' && frame.props.muted === true && frame.props.playsInline === true && !frame.props.controls && frame.props.tabIndex === -1)
    if (typeof frame.props.onError === 'function') { frame.props.onError(); await settle(8) }
    const tileAfter = byClass('dsxxg-tile').find(tile => textOf(tile).includes('▶'))
    check('缩略条视频首帧失败后退回文字播放标记', tileAfter !== undefined)
  }

  // 「复制」走的是 /files 的 copy，不是跳转
  calls.length = 0
  const copyBtn = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('复制一份'))[0]
  check('有「复制一份」按钮', copyBtn !== undefined)
  if (copyBtn !== undefined) {
    copyBtn.props.onClick()
    await settle(20)
    const cp = calls.filter((c) => c.url === '/dsh-xgif/files')[0]
    check('复制请求走 /files', cp !== undefined)
    check('复制动作是 copy', cp !== undefined && JSON.parse(cp.init.body).action === 'copy', cp && cp.init.body)
  }

  // 改名后立即预览新文件，复制也必须使用新名。
  mutateFiles = true
  findAll(n => n.type === 'button' && textOf(n) === '["改名"]')[0].props.onClick()
  await settle(8)
  const renameInput = findAll(n => n.type === 'input' && n.props.className.includes('dsxxg-input-sm'))[0]
  renameInput.props.onChange({ target: { value: 'renamed.gif' } })
  await settle(8)
  findAll(n => n.type === 'input' && n.props.className.includes('dsxxg-input-sm'))[0].props.onKeyDown({ key: 'Enter' })
  await settle(12)
  check('改名后预览指向新文件名', textOf(byClass('dsxxg-detail-file')[0]).includes('renamed.gif'))
  calls.length = 0
  findAll(n => n.type === 'button' && textOf(n) === '["复制"]')[0].props.onClick()
  await settle(8)
  check('改名后复制使用新文件名', calls.some(c => c.url === '/dsh-xgif/files' && JSON.parse(c.init.body).name === 'renamed.gif'))
  mutateFiles = false
  RECENT.items[0].files = initialFiles.slice()
  // 缩略图用 Host 的文件路由，而不是本地路径
  check('缩略图走 /dsh-xgif/file', JSON.stringify(tree).includes('/dsh-xgif/file?dir='))
}

// ── 回归：切走再切回来，内容不能丢 ────────────────────────────
// 真的会这样：点侧边栏切到聊天，再切回 X GIF，React 把面板整个卸载重建。
// 状态若只存在组件里就会回到空面板 —— 这正是要防的那件事。
{
  const mainView = regs.find((r) => r.d.name === 'main').c
  // store 是跨用例共享的：前面几段可能把 tab 停在「已下载」上，先切回「下载」。
  stack = [{ cells: [], cursor: 0 }]
  dirty = false
  tree = mainView({})
  await settle(10)
  const getTab = findAll((n) => n.type === 'button').filter((b) => {
    const x = textOf(b)
    return x.includes('下载') && !x.includes('所选') && !x.includes('已下载')
  })[0]
  if (getTab !== undefined) { getTab.props.onClick(); await settle(10) }

  // 在一个"新挂载"的面板里贴地址、读列表
  const inp = findAll((n) => n.type === 'input')[0]
  inp.props.onChange({ target: { value: 'https://x.com/liamAlpha_cn/status/2130580636994064442' } })
  await settle(6)
  const readBtn = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('读一下'))[0]
  readBtn.props.onClick()
  await settle(30)
  check('重建前：列表已经读出来了', byClass('dsxxg-cell').length === 3, String(byClass('dsxxg-cell').length))

  // 模拟"切走再回来"：丢掉所有组件状态，重新挂载
  stack = [{ cells: [], cursor: 0 }]
  dirty = false
  tree = mainView({})
  await settle(12)
  check('重建后：地址还在', findAll((n) => n.type === 'input')[0].props.value.includes('2130580636994064442'))
  check('重建后：列表还在', byClass('dsxxg-cell').length === 3, String(byClass('dsxxg-cell').length))
  check('重建后：勾选还在', byClass('dsxxg-cell-on').length === 3, String(byClass('dsxxg-cell-on').length))
  check('重建后：分区标签还在', findAll((n) => n.type === 'button').some((b) => textOf(b).includes('已下载')))

  // 切到「已下载」也要保住这个 tab 选择
  const own = findAll((n) => n.type === 'button').filter((b) => textOf(b).includes('已下载'))[0]
  own.props.onClick()
  await settle(16)
  stack = [{ cells: [], cursor: 0 }]
  dirty = false
  tree = mainView({})
  await settle(12)
  check('重建后：仍停在「已下载」', byClass('dsxxg-item').length === 3, String(byClass('dsxxg-item').length))
}

// ── 回归：locale 服务整个缺位时也不能白屏 ──────────────────────
// 白屏的真凶就是组件里拿不到 `t` 就抛错。这条用另一个 vm 重新加载 bundle，
// 只给 slots 不给 locale，然后直接把 main 组件渲染出来。
{
  let loaded2 = null
  const sb2 = {
    window: { __ModuleLoader__: { load: (m) => { loaded2 = m } } },
    document: {
      createElement: () => ({ setAttribute () {}, appendChild () {}, dataset: {}, style: {} }),
      head: { appendChild () {} },
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener () {}, removeEventListener () {},
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, items: [], root: '', missing: true }), text: async () => '{}' }),
    console, setTimeout, clearTimeout, URL, URLSearchParams, encodeURIComponent,
    Promise, Date, Number, String, Array, Object, JSON, Math, Error,
  }
  vm.createContext(sb2)
  vm.runInContext(src, sb2)
  const mod2 = loaded2.factory((n) => { if (n === 'react') return React; throw new Error('unexpected require: ' + n) })
  const regs2 = []
  let threw = null
  try {
    mod2.apply({
      effect: (f) => { f() },
      slots: { inject: (n, cb) => cb(), register: (d, c) => { regs2.push({ d, c }); return () => {} } },
      // 故意不给 locale
    })
  } catch (e) { threw = e }
  check('缺 locale 服务时 apply 不抛', threw === null, threw && String(threw.message))
  const v2 = regs2.find((r) => r.d.name === 'main')
  check('缺 locale 时 main 仍注册', v2 !== undefined)
  let renderError = null
  let tree2 = null
  try {
    stack = [{ cells: [], cursor: 0 }]
    dirty = false
    tree2 = v2.c({})
    for (let i = 0; i < 8; i++) { dirty = false; tree2 = v2.c({}); stack[0].cursor = 0; await new Promise((r) => setTimeout(r, 5)) }
  } catch (e) { renderError = e }
  check('缺 locale 时渲染不抛', renderError === null, renderError && String(renderError.message))
  check('缺 locale 时有实际内容（不是白屏）', tree2 !== null && JSON.stringify(tree2).length > 200, tree2 === null ? 'null' : String(JSON.stringify(tree2).length) + ' chars')
}

// 面板里的进度轮询会挂一个 setTimeout：它是生产代码该有的行为，但会让这个
// 脚本一直不退出。断言跑完就显式收尾。
clearTimeout !== undefined && (async () => {})()

if (failures.length > 0) {
  console.error('\n' + String(failures.length) + ' 项失败')
  process.exit(1)
}
console.log('\n面板渲染检查全部通过')
process.exit(0)
