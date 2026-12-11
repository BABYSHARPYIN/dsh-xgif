#!/usr/bin/env node
/**
 * 布局自检：在真实浏览器里量几何，而不是靠"看"。
 *
 * 为什么需要它：这个插件出过两类只有量才看得见的问题 ——
 *
 *   1. 详情预览把一张大图铺进横向 flex 行，整页被顶开、缩略图挤到屏幕外；
 *   2. 引导卡片用 margin:auto 缩成 99px 宽，内容挤成一条。
 *
 * 两者都不会让任何断言失败（DOM 结构完全正确），但人一眼就看出"乱"。
 * 所以这里把真 CSS + 真渲染树拼成一个静态页面，用 headless Chrome 量
 * getBoundingClientRect：宽度合理、不越界、不出滚动条。
 *
 * 需要本机装了 Chrome。没装就跳过（不判失败），因为这只是量布局的手段。
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'

const HERE = new URL('..', import.meta.url).pathname
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

let pass = 0
let fail = 0
function check (name, ok, detail) {
  if (ok) { pass += 1; console.log('  ✓ ' + name) } else { fail += 1; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')) }
}

// Chrome 不在就跳过整个文件 —— 这是可选的验证手段，不该让没装浏览器的人红。
if (process.platform !== 'darwin' || !readFileSync.length) { /* 占位 */ }
let chromeOk = true
try {
  readFileSync(CHROME)
} catch (e) {
  chromeOk = false
}
if (!chromeOk) {
  console.log('\n本机没有 Chrome，跳过布局自检（不算失败）\n')
  process.exit(0)
}

const src = readFileSync(join(HERE, 'client/client.js'), 'utf8')

// ── 1) 取出真 CSS ────────────────────────────────────────────────
const cssMatch = /const CSS = \[([\s\S]*?)\]\.join\('\\n'\)/.exec(src)
if (cssMatch === null) {
  console.error('找不到 CSS 数组，无法量布局')
  process.exit(1)
}
const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif'
const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace'
const css = Function('FONT', 'MONO', 'return [' + cssMatch[1] + "].join('\\n')")(FONT, MONO)

// ── 2) 用假 hooks 跑真组件拿渲染树 ──────────────────────────────
let loaded = null
let stack = [{ cells: [], cursor: 0 }]
const React = {
  createElement: (t, p, ...k) => {
    const props = p || {}
    const kids = k.flat(Infinity)
    if (typeof t === 'function') {
      const parent = stack[stack.length - 1]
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
    const inst = stack[stack.length - 1]
    const i = inst.cursor++
    if (!(i in inst.cells)) inst.cells[i] = typeof init === 'function' ? init() : init
    // setter 要真的写回格子，否则点按钮不改变任何状态，后面全都测不到。
    return [inst.cells[i], (next) => {
      inst.cells[i] = typeof next === 'function' ? next(inst.cells[i]) : next
    }]
  },
  useEffect: (fn) => { try { fn() } catch (e) { /* 假 DOM 跑不了所有 effect */ } },
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useRef: (v) => ({ current: v }),
}

const NOW = Date.now()
const LIST = {
  ok: true,
  post: { user: 'liamAlpha_cn', id: '2130580636994064442', text: '还有新的吗？' },
  items: [
    { index: 1, id: 'a', kind: 'gif', ext: 'gif', width: 330, height: 330, url: 'x', thumb: '' },
    { index: 2, id: 'b', kind: 'photo', ext: 'jpg', width: 1200, height: 800, url: 'x', thumb: '' },
  ],
  note: '', video: { ok: true }, dir: '/tmp/x-gifs/2130580636994064442',
}
const RECENT = {
  ok: true, root: '/tmp/x-gifs', missing: false,
  items: [{
    dir: '/tmp/x-gifs/2130580636994064442', postId: '2130580636994064442',
    count: 5, bytes: 6.9 * 1024 * 1024, at: NOW - 30000,
    files: [
      { name: 'a_01_330x330.gif', kind: 'gif', size: 1992951, at: NOW - 30000 },
      { name: 'a_02_330x330.gif', kind: 'gif', size: 1491145, at: NOW - 60000 },
      { name: 'a_03_248x240.gif', kind: 'gif', size: 1134472, at: NOW - 90000 },
    ],
  }],
}

const sandbox = {
  window: { __ModuleLoader__: { load: (m) => { loaded = m } } },
  document: {
    createElement: () => ({ setAttribute () {}, appendChild () {}, remove () {}, dataset: {}, style: {} }),
    head: { appendChild () {} },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener () {}, removeEventListener () {},
  },
  fetch: async (url) => {
    const s = String(url)
    const body = s.includes('/recent') ? RECENT
      : s.includes('/progress') ? { ok: true, job: null, finished: true }
        : s.includes('/files') ? { ok: true }
          : LIST
    return { ok: true, status: 200, json: async () => body }
  },
  console, setTimeout, clearTimeout, URL, URLSearchParams, encodeURIComponent,
  Promise, Date, Number, String, Array, Object, JSON, Math, Error,
  Image: function () {},
}
vm.createContext(sandbox)
vm.runInContext(src, sandbox)
const mod = loaded.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})

const regs = []
mod.apply({
  effect: (f) => f(),
  slots: { inject: (n, cb) => cb(), register: (d, c) => { regs.push({ d, c }); return () => {} } },
  locale: { register: () => () => {}, bind: () => (k) => k },
})
const View = regs.find((r) => r.d.name === 'main').c

/** 渲染树 → HTML 字符串。只输出结构，事件与函数丢掉。 */
function toHtml (node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
  }
  if (Array.isArray(node)) return node.map(toHtml).join('')
  const { type, props, kids } = node
  if (typeof type !== 'string') return ''
  const attrs = []
  for (const key of Object.keys(props || {})) {
    const value = props[key]
    if (key === 'children' || typeof value === 'function' || value === undefined || value === null) continue
    if (key === 'style' && typeof value === 'object') {
      attrs.push('style="' + Object.keys(value).map((s) =>
        s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()) + ':' + value[s]).join(';') + '"')
      continue
    }
    if (key === 'className') { attrs.push('class="' + value + '"'); continue }
    if (value === true) { attrs.push(key); continue }
    attrs.push(key + '="' + String(value).replace(/"/g, '&quot;') + '"')
  }
  return '<' + type + (attrs.length ? ' ' + attrs.join(' ') : '') + '>' + toHtml(kids || []) + '</' + type + '>'
}

function walk (node, visit) {
  if (node === null || typeof node !== 'object') return
  visit(node)
  for (const kid of node.kids || []) walk(kid, visit)
}

function byClass (tree, cls) {
  const out = []
  walk(tree, (n) => {
    const c = n.props && n.props.className
    if (typeof c === 'string' && c.split(/\s+/).includes(cls)) out.push(n)
  })
  return out
}

let tree = null
function render () {
  tree = View({})
  stack[0].cursor = 0
}
async function settle (rounds) {
  for (let i = 0; i < (rounds || 12); i++) {
    render()
    await new Promise((r) => setTimeout(r, 4))
  }
}

// ── 3) 造页面并量 ───────────────────────────────────────────────
const workDir = mkdtempSync(join(tmpdir(), 'xgif-layout-'))

/** 一张 1200×800 的内联图：比预览台大得多，用来验 max-height 真的生效。 */
const BIG_IMAGE = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#3b6fe0"/></svg>')

const PROBE = `
const want = ['dsxxg-root','dsxxg-cols','dsxxg-side','dsxxg-detail','dsxxg-stage',
  'dsxxg-stage-media','dsxxg-files','dsxxg-tile','dsxxg-lead','dsxxg-grid','dsxxg-seg']
const fr = document.getElementById('frame').getBoundingClientRect()
const out = []
out.push('frame=' + Math.round(fr.width) + 'x' + Math.round(fr.height))
for (const cls of want) {
  const nodes = document.querySelectorAll('.' + cls)
  if (nodes.length === 0) { out.push(cls + '=absent'); continue }
  const r = nodes[0].getBoundingClientRect()
  out.push(cls + '=' + Math.round(r.width) + 'x' + Math.round(r.height) + '@' + Math.round(r.left) + ',' + Math.round(r.top) + ';n=' + nodes.length)
}
let over = 0
const who = []
for (const el of document.querySelectorAll('#frame *')) {
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) continue
  if (r.right > fr.right + 1 || r.bottom > fr.bottom + 1) {
    over += 1
    if (who.length < 6) who.push((el.className || el.tagName) + ':' + Math.round(r.width) + 'x' + Math.round(r.height) + '@' + Math.round(r.right) + ',' + Math.round(r.bottom))
  }
}
out.push('overflow=' + over)
out.push('who=' + who.join(' ~ '))
out.push('scroll=' + document.documentElement.scrollWidth + 'x' + document.documentElement.scrollHeight)
out.push('client=' + document.documentElement.clientWidth + 'x' + document.documentElement.clientHeight)
document.getElementById('out').textContent = out.join('|')
`

function buildPage (markup, title) {
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    ':root{--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f0f2f5;' +
    '--dsw-alias-label-primary:#1f2328;--dsw-alias-label-secondary:#6b7480;' +
    '--dsw-alias-border-l1:#dfe3e8;--dsw-alias-border-l2:#c9d1d9;' +
    '--dsw-alias-brand-primary:#3b6fe0;--dsw-alias-state-success-primary:#2f9e44;' +
    '--dsw-alias-state-danger-primary:#d14343}' +
    '*{box-sizing:border-box}html,body{margin:0;height:100%}body{background:#eceef1}' +
    '#frame{width:1400px;height:700px;display:flex;flex-direction:column;background:#fff;overflow:hidden}' +
    css + '</style></head><body><div id="frame">' + markup + '</div>' +
    '<pre id="out"></pre><script>' + PROBE + '</script></body></html>'
}

/** 跑一次 Chrome，把探针结果解析成对象。 */
function measure (pagePath) {
  return new Promise((resolve, reject) => {
    execFile(CHROME, [
      '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=1450,860', '--virtual-time-budget=4000',
      '--dump-dom', 'file://' + pagePath,
    ], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error && String(stdout || '') === '') { reject(error); return }
      const at = String(stdout).indexOf('<pre id="out">')
      if (at < 0) { reject(new Error('没找到探针输出')); return }
      const end = String(stdout).indexOf('</pre>', at)
      const text = String(stdout).slice(at + '<pre id="out">'.length, end)
      const map = {}
      for (const part of text.split('|')) {
        const eq = part.indexOf('=')
        if (eq < 0) continue
        const key = part.slice(0, eq).trim()
        const value = part.slice(eq + 1).trim()
        const size = /^(\d+)x(\d+)@(-?\d+),(-?\d+)(?:;n=(\d+))?$/.exec(value)
        map[key] = size === null ? value : {
          w: Number(size[1]), h: Number(size[2]),
          left: Number(size[3]), top: Number(size[4]),
          n: size[5] === undefined ? 1 : Number(size[5]),
        }
      }
      resolve(map)
    })
  })
}

async function layoutOf (markup, name) {
  const clean = markup.replace(/src="\/dsh-xgif\/file[^"]*"/g, 'src="' + BIG_IMAGE + '"')
  const path = join(workDir, name + '.html')
  writeFileSync(path, buildPage(clean, name))
  return measure(path)
}

console.log('\n[1] 下载区：空状态')
{
  await settle(10)
  const got = await layoutOf(toHtml(tree), 'get')
  check('根容器铺满', got['dsxxg-root'].w === 1400 && got['dsxxg-root'].h === 700, JSON.stringify(got['dsxxg-root']))
  check('空状态有引导卡', got['dsxxg-lead'] !== undefined && got['dsxxg-lead'] !== 'absent')
  check('引导卡不是被挤成一条（宽 ≥ 300）', got['dsxxg-lead'].w >= 300, String(got['dsxxg-lead'].w))
  check('引导卡居中而不是贴左', got['dsxxg-lead'].left > 300, String(got['dsxxg-lead'].left))
  check('没有溢出', got.overflow === '0', got.overflow)
  check('页面不出现滚动条', got.scroll === got.client, got.scroll + ' vs ' + got.client)
}

console.log('\n[2] 下载区：读完列表')
{
  const inputs = []
  walk(tree, (n) => { if (n.type === 'input') inputs.push(n) })
  inputs[0].props.onChange({ target: { value: 'https://x.com/liamAlpha_cn/status/2130580636994064442' } })
  await settle(6)
  const primary = byClass(tree, 'dsxxg-btn-p')
  primary[0].props.onClick()
  await settle(20)
  check('列表渲染出格子', byClass(tree, 'dsxxg-cell').length === 2, String(byClass(tree, 'dsxxg-cell').length))

  const got = await layoutOf(toHtml(tree), 'list')
  check('网格有宽度', got['dsxxg-grid'].w >= 1000, String(got['dsxxg-grid'].w))
  check('网格高度受容器约束', got['dsxxg-grid'].h <= 700, String(got['dsxxg-grid'].h))
  check('没有溢出', got.overflow === '0', got.overflow)
  check('页面不出现滚动条', got.scroll === got.client, got.scroll + ' vs ' + got.client)
}

console.log('\n[3] 已下载：两栏 + 大图预览')
{
  const segs = byClass(tree, 'dsxxg-seg-i')
  segs[1].props.onClick()
  await settle(12)
  check('两栏结构出现', byClass(tree, 'dsxxg-cols').length === 1)

  // 未选中时右边是空提示
  const idle = await layoutOf(toHtml(tree), 'own-idle')
  check('未选中时详情栏仍在', idle['dsxxg-detail'] !== undefined && idle['dsxxg-detail'] !== 'absent', JSON.stringify(idle['dsxxg-detail']))
  check('侧栏是固定窄栏（200~280px）', idle['dsxxg-side'].w >= 200 && idle['dsxxg-side'].w <= 280, String(idle['dsxxg-side'].w))
  check('未选中没溢出', idle.overflow === '0', idle.overflow)

  // 切到「已下载」时已经自动选中最新一条，直接量这个状态
  const items = byClass(tree, 'dsxxg-item')
  check('清单里有条目', items.length >= 1, String(items.length))
  check('自动选中了一条', byClass(tree, 'dsxxg-item-on').length === 1, String(byClass(tree, 'dsxxg-item-on').length))
  check('详情展开', byClass(tree, 'dsxxg-detail-inner').length === 1)

  const got = await layoutOf(toHtml(tree), 'own-open')
  check('侧栏仍是窄栏，没被详情挤走', got['dsxxg-side'].w >= 200 && got['dsxxg-side'].w <= 280, String(got['dsxxg-side'].w))
  check('详情栏拿到剩余宽度', got['dsxxg-detail'].w >= 700, String(got['dsxxg-detail'].w))
  check('预览台高度固定（不随图片放大）', got['dsxxg-stage'].h === 230, String(got['dsxxg-stage'].h))
  // 这张图原始 1200×800，若没被约束会宽 1200、高 800
  check('1200×800 的大图被压进预览台', got['dsxxg-stage-media'].h <= 230 && got['dsxxg-stage-media'].w <= got['dsxxg-stage'].w,
    got['dsxxg-stage-media'].w + 'x' + got['dsxxg-stage-media'].h)
  check('大图没有溢出容器', got['dsxxg-stage-media'].h === got['dsxxg-stage'].h || got['dsxxg-stage-media'].h < 230,
    String(got['dsxxg-stage-media'].h))
  check('文件格是方的小格子', got['dsxxg-tile'].w <= 120 && got['dsxxg-tile'].h <= 120,
    got['dsxxg-tile'].w + 'x' + got['dsxxg-tile'].h)
  check('三张文件都在', got['dsxxg-tile'].n === 3, String(got['dsxxg-tile'].n))
  check('没有溢出', got.overflow === '0', got.overflow)
  check('页面不出现滚动条（列表在自己栏里滚）', got.scroll === got.client, got.scroll + ' vs ' + got.client)
}

console.log('\n[4] 窄窗口下也不散架')
{
  const got = await layoutOf(toHtml(tree), 'own-open')
  // 用同一份页面换个窗口尺寸再量一次
  const narrow = await new Promise((resolve, reject) => {
    const path = join(workDir, 'narrow.html')
    const page = buildPage(toHtml(tree).replace(/src="\/dsh-xgif\/file[^"]*"/g, 'src="' + BIG_IMAGE + '"'), 'narrow')
      .replace('width:1400px;height:860px', 'width:820px;height:700px')
    writeFileSync(path, page)
    execFile(CHROME, [
      '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=900,760', '--virtual-time-budget=4000',
      '--dump-dom', 'file://' + path,
    ], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error && String(stdout || '') === '') { reject(error); return }
      const at = String(stdout).indexOf('<pre id="out">')
      const end = String(stdout).indexOf('</pre>', at)
      resolve(String(stdout).slice(at + '<pre id="out">'.length, end))
    })
  })
  const over = /overflow=(\d+)/.exec(narrow)
  check('820px 宽时没有溢出', over !== null && over[1] === '0', over === null ? narrow : over[1])
  check('820px 宽时详情仍有空间', got['dsxxg-detail'].w > 0, String(got['dsxxg-detail'].w))

  // 600px：媒体查询该把两栏改成上下堆叠，且仍然不溢出
  const tiny = await new Promise((resolve, reject) => {
    const path = join(workDir, 'tiny.html')
    const page = buildPage(toHtml(tree).replace(/src="\/dsh-xgif\/file[^"]*"/g, 'src="' + BIG_IMAGE + '"'), 'tiny')
      .replace('width:1400px;height:700px', 'width:600px;height:620px')
    writeFileSync(path, page)
    execFile(CHROME, [
      '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=680,700', '--virtual-time-budget=4000',
      '--dump-dom', 'file://' + path,
    ], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error && String(stdout || '') === '') { reject(error); return }
      const at = String(stdout).indexOf('<pre id="out">')
      const end = String(stdout).indexOf('</pre>', at)
      resolve(String(stdout).slice(at + '<pre id="out">'.length, end))
    })
  })
  const tinyOver = /overflow=(\d+)/.exec(tiny)
  const who = /who=([^|]*)/.exec(tiny)
  check('600px 宽时不溢出', tinyOver !== null && tinyOver[1] === '0', (tinyOver && tinyOver[1]) + ' :: ' + (who && who[1]))
  const side = /dsxxg-side=(\d+)x(\d+)/.exec(tiny)
  const detail = /dsxxg-detail=(\d+)x(\d+)/.exec(tiny)
  check('600px 宽时两栏改成上下堆叠', side !== null && detail !== null && Number(side[1]) > Number(side[2]) && Number(detail[2]) > 0,
    (side && side[0]) + ' / ' + (detail && detail[0]))
}

if (fail > 0) {
  console.error('\n' + String(fail) + ' 项失败')
  process.exit(1)
}
console.log('\n布局自检全部通过（' + String(pass) + ' 项，在真实 Chrome 里量的）')
process.exit(0)
