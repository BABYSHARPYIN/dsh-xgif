/**
 * X GIF 面板 —— 浏览器半端。
 *
 * 两个分区：贴地址下载、已下载的贴子。
 * 面板自己不发网络请求、不碰文件系统：读列表、取缩略图、写文件、开目录都走
 * index.js 那五个路由 —— 面板里没有一条路径能绕过 Host 的域名白名单，也没有
 * 一条路径能决定写到哪里。
 *
 * 视觉上贴着 macOS：8pt 间距栅格、8~10pt 圆角、发丝分隔线、分段控件、分组列表。
 * 所有颜色取自 --dsw-alias-* 令牌，明暗主题共用一份样式；文案走 Client locale
 * 服务，跟随界面语言。
 */
window.__ModuleLoader__.load({
  id: 'dsh-xgif',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    const API_LIST = '/dsh-xgif/list?url='
    const API_SAVE = '/dsh-xgif/save'
    const API_RECENT = '/dsh-xgif/recent'
    const API_OPEN = '/dsh-xgif/open'

    const NS = 'dsh-xgif'

    const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",' +
      'system-ui,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif'
    const MONO = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace'

    /**
     * 文案。
     *
     * 键是有意义的短名，值是整句 —— 不做词序拼接，翻译时不会被语序绊住。
     * 需要数字的地方由调用处拼，避免依赖插值实现。
     */
    const DICTS = {
      zh: {
        title: 'X GIF',
        subtitle: '把 X 贴子里的 GIF 存成本地文件',
        tabGet: '下载',
        tabOwn: '已下载',
        placeholder: 'https://x.com/某人/status/1234567890/video/2',
        hint: '不带 /video/编号 就下载这条贴子里的全部 GIF',
        read: '读一下',
        reading: '正在读…',
        needUrl: '先贴一条贴子地址',
        cantRead: '读不到这条贴子',
        hostFailed: '请求 Host 失败：',
        badResponse: 'Host 返回了无法解析的内容（HTTP ',
        saveAll: '下载全部（',
        saveSel: '下载所选（',
        unitCount: ' 个）',
        selectAll: '全选',
        unselectAll: '取消全选',
        kindPhoto: '图片',
        kindVideo: '视频',
        saveOne: '下载这张',
        saving: '正在下载…',
        failed: '下载失败',
        savedOne: '存好 1 张',
        savedN: '存好 ',
        savedSuffix: ' 张',
        reveal: '在访达中显示',
        opening: '正在打开…',
        cantOpen: '打不开这个目录',
        cantReadHistory: '读不到下载记录',
        readingHistory: '正在读下载记录…',
        emptyList: '还没有下载记录',
        emptyListSub: '在「下载」里贴一条贴子地址，存下来的 GIF 会出现在这里',
        emptyPost: '这条贴子里没有 GIF',
        gifCount: ' 张',
        where: '保存到',
        again: '再贴一条',
        noPreview: '无预览',
        justNow: '刚刚',
        minutesAgo: ' 分钟前',
        today: '今天',
        yesterday: '昨天',
        week: '最近 7 天',
        earlier: '更早',
        post: '贴子 ',
      },
      en: {
        title: 'X GIF',
        subtitle: 'Save the GIFs inside an X post locally',
        tabGet: 'Download',
        tabOwn: 'Downloaded',
        placeholder: 'https://x.com/someone/status/1234567890/video/2',
        hint: 'Leave out /video/N to download every GIF in the post',
        read: 'Read post',
        reading: 'Reading…',
        needUrl: 'Paste a post address first',
        cantRead: 'Could not read that post',
        hostFailed: 'Request to the Host failed: ',
        badResponse: 'The Host returned something unparseable (HTTP ',
        saveAll: 'Download all (',
        saveSel: 'Download selected (',
        unitCount: ')',
        selectAll: 'Select all',
        unselectAll: 'Deselect all',
        kindPhoto: 'Photo',
        kindVideo: 'Video',
        saveOne: 'Download this one',
        saving: 'Downloading…',
        failed: 'Download failed',
        savedOne: 'Saved 1 file',
        savedN: 'Saved ',
        savedSuffix: '',
        reveal: 'Reveal in Finder',
        opening: 'Opening…',
        cantOpen: 'Could not open that folder',
        cantReadHistory: 'Could not read the download history',
        readingHistory: 'Reading the download history…',
        emptyList: 'Nothing downloaded yet',
        emptyListSub: 'Paste a post address under Download and its GIFs will show up here',
        emptyPost: 'This post has no GIFs',
        gifCount: ' GIFs',
        where: 'Saved to',
        again: 'Paste another',
        noPreview: 'No preview',
        justNow: 'just now',
        minutesAgo: ' min ago',
        today: 'Today',
        yesterday: 'Yesterday',
        week: 'Last 7 days',
        earlier: 'Earlier',
        post: 'Post ',
      },
    }

    /** 分组标题用到的顺序，跟 DICTS 里的键对应。 */
    const GROUPS = [
      { key: 'today', days: 0 },
      { key: 'yesterday', days: 1 },
      { key: 'week', days: 7 },
      { key: 'earlier', days: Infinity },
    ]

    const CSS = [
      '.dsxxg-root{display:flex;flex-direction:column;height:100%;min-height:0;font-family:' + FONT + ';font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;color:var(--dsw-alias-label-primary)}',
      '.dsxxg-wrap{display:flex;flex-direction:column;height:100%;min-height:0;gap:16px;padding:20px 20px 16px}',
      '.dsxxg-head{display:flex;flex-direction:column;gap:3px;flex:none}',
      '.dsxxg-title{font-size:15px;font-weight:600;letter-spacing:-.01em}',
      '.dsxxg-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',

      // 分段控件
      '.dsxxg-seg{display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);flex:none}',
      '.dsxxg-seg-i{flex:1;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12.5px;font-weight:500;padding:5px 10px;cursor:pointer;transition:background .14s,color .14s,box-shadow .14s;white-space:nowrap}',
      '.dsxxg-seg-i:hover{color:var(--dsw-alias-label-primary)}',
      '.dsxxg-seg-i[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.12)}',
      '.dsxxg-seg-i:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',

      // 输入行
      '.dsxxg-form{display:flex;gap:8px;flex:none;align-items:center}',
      '.dsxxg-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:7px 10px;color:inherit;font-size:13px;font-family:inherit;outline:none;transition:border-color .14s,box-shadow .14s}',
      '.dsxxg-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:.75}',
      '.dsxxg-input:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent)}',

      // 按钮：主要 / 次要 / 文字三级
      '.dsxxg-btn{flex:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:7px 14px;font-size:13px;font-family:inherit;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .14s,border-color .14s,color .14s,opacity .14s}',
      '.dsxxg-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-btn:active:not(:disabled){transform:translateY(.5px)}',
      '.dsxxg-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dsxxg-btn:disabled{opacity:.42;cursor:default}',
      '.dsxxg-btn-p{border-color:transparent;background:var(--dsw-alias-brand-primary);color:#fff;font-weight:600}',
      '.dsxxg-btn-p:hover:not(:disabled){background:var(--dsw-alias-brand-primary);color:#fff;opacity:.9;border-color:transparent}',
      '.dsxxg-btn-q{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary);padding:6px 8px}',
      '.dsxxg-btn-q:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:transparent}',

      // 提示
      '.dsxxg-note{font-size:12px;line-height:1.55;flex:none;display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.dsxxg-err{color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-error-primary,#d14343))}',
      '.dsxxg-ok{color:var(--dsw-alias-state-success-primary)}',
      '.dsxxg-muted{color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-path{font-family:' + MONO + ';font-size:11px;word-break:break-all;color:var(--dsw-alias-label-secondary)}',

      // 贴子信息
      '.dsxxg-post{flex:none;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:9px 11px;display:flex;flex-direction:column;gap:3px;max-height:92px;overflow:auto;background:var(--dsw-alias-bg-layer-1)}',
      '.dsxxg-who{font-size:12px;font-weight:600}',
      '.dsxxg-text{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}',

      // GIF 格子
      '.dsxxg-grid{flex:1;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(124px,1fr));gap:10px;align-content:start;padding:2px 2px 6px}',
      '.dsxxg-cell{position:relative;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;transition:border-color .14s,transform .14s;cursor:pointer}',
      '.dsxxg-cell:hover{border-color:var(--dsw-alias-brand-primary);transform:translateY(-1px)}',
      '.dsxxg-cell:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsxxg-cell-on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}',
      '.dsxxg-check{position:absolute;top:6px;left:6px;width:18px;height:18px;border-radius:50%;border:1.5px solid rgba(255,255,255,.9);background:rgba(0,0,0,.45);color:#fff;font-size:12px;line-height:16px;text-align:center;font-weight:700;z-index:2}',
      '.dsxxg-cell-on .dsxxg-check{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.dsxxg-kind{position:absolute;top:6px;right:6px;font-size:10px;font-weight:600;letter-spacing:.02em;padding:1px 6px;border-radius:5px;background:rgba(0,0,0,.55);color:#fff;z-index:2;pointer-events:none}',
      '.dsxxg-shot{width:100%;aspect-ratio:1/1;object-fit:cover;display:block;background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-shot-empty{width:100%;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);font-size:11px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-idx{font-weight:600;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums}',
      '.dsxxg-dims{font-variant-numeric:tabular-nums;font-family:' + MONO + ';font-size:10.5px}',
      '.dsxxg-cell-btn{position:absolute;inset:auto 6px 28px auto;border-radius:7px;border:1px solid rgba(255,255,255,.24);background:rgba(0,0,0,.6);color:#fff;font-size:11px;padding:3px 9px;cursor:pointer;font-family:inherit;opacity:0;transition:opacity .14s}',
      '.dsxxg-cell:hover .dsxxg-cell-btn,.dsxxg-cell:focus-within .dsxxg-cell-btn{opacity:1}',
      '.dsxxg-cell-btn:focus-visible{opacity:1;outline:2px solid #fff;outline-offset:1px}',

      // 已下载：分组列表
      '.dsxxg-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:14px;padding:2px 2px 6px}',
      '.dsxxg-grp{display:flex;flex-direction:column;gap:6px}',
      '.dsxxg-grp-h{font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary);padding:0 2px}',
      '.dsxxg-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}',
      '.dsxxg-row{display:flex;align-items:center;gap:10px;padding:9px 11px;border-top:1px solid var(--dsw-alias-border-l1);background:transparent;transition:background .14s}',
      '.dsxxg-row:first-child{border-top:0}',
      '.dsxxg-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;cursor:pointer;border:0;background:transparent;color:inherit;font-family:inherit;text-align:left;padding:0}',
      '.dsxxg-row-main:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:4px}',
      '.dsxxg-row-t{display:flex;align-items:baseline;gap:7px;min-width:0}',
      '.dsxxg-row-id{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsxxg-row-n{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.dsxxg-row-s{font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:6px;align-items:center;min-width:0}',
      '.dsxxg-dot{opacity:.45}',
      '.dsxxg-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12.5px;text-align:center;padding:0 24px}',
      '.dsxxg-empty-t{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}',
    ].join('\n')

    function insertCss () {
      if (typeof document === 'undefined') return
      const id = 'dsh-xgif/styles.css'
      if (document.querySelector('style[data-plugin-css=' + JSON.stringify(id) + ']') !== null) return
      const tag = document.createElement('style')
      tag.setAttribute('data-plugin-css', id)
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    /**
     * 当前语言的取值函数。
     *
     * 一开始是恒等函数 —— 万一 locale 服务不可用，界面上出现的是键名而不是
     * 一片白屏。`apply` 里换成真正的翻译函数。
     *
     * 刻意放在模块作用域而不是从 props 传：slot 渲染组件时不保证传任何东西，
     * 之前把 `t` 挂在 props 上，结果组件里是 undefined，第一次取文案就抛错，
     * 整个面板白屏。闭包取就不会有这个问题。
     */
    let translate = function (key) { return key }

    const el = React.createElement

    function t (key) { return translate(key) }

    async function getJson (url, init) {
      const res = await fetch(url, init)
      const body = await res.json().catch(() => null)
      return body
    }

    /** 1234567 → "1.2 MB"。列表里要能一眼看出大小，不必精确到字节。 */
    function sizeText (bytes) {
      const n = typeof bytes === 'number' && isFinite(bytes) ? bytes : 0
      if (n < 1024) return String(n) + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB'
      return (n / 1024 / 1024).toFixed(1) + ' MB'
    }

    function two (n) { return n < 10 ? '0' + String(n) : String(n) }

    /**
     * 相对时间：今天之内说"几分钟前/今天 14:20"，昨天说"昨天 14:20"，
     * 今年之内说"12月9日"，跨年才带年份 —— 跟访达里那种说法一致。
     */
    function whenText (ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return ''
      const now = Date.now()
      const at = new Date(ms)
      const diff = now - ms
      if (diff >= 0 && diff < 60 * 1000) return t('justNow')
      if (diff >= 0 && diff < 60 * 60 * 1000) return String(Math.floor(diff / 60000)) + t('minutesAgo')
      const today = new Date(now)
      const sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()
      if (sameDay) return t('today') + ' ' + two(at.getHours()) + ':' + two(at.getMinutes())
      const y = new Date(now - 24 * 60 * 60 * 1000)
      const isYesterday = at.getFullYear() === y.getFullYear() && at.getMonth() === y.getMonth() && at.getDate() === y.getDate()
      if (isYesterday) return t('yesterday') + ' ' + two(at.getHours()) + ':' + two(at.getMinutes())
      if (at.getFullYear() === today.getFullYear()) return (at.getMonth() + 1) + '/' + at.getDate()
      return at.getFullYear() + '/' + (at.getMonth() + 1) + '/' + at.getDate()
    }

    /** 分到「今天 / 昨天 / 最近 7 天 / 更早」里的哪一组。 */
    function groupOf (ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return 'earlier'
      const now = Date.now()
      const at = new Date(ms)
      const today = new Date(now)
      if (at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()) return 'today'
      const y = new Date(now - 24 * 60 * 60 * 1000)
      if (at.getFullYear() === y.getFullYear() && at.getMonth() === y.getMonth() && at.getDate() === y.getDate()) return 'yesterday'
      if (now - ms < 7 * 24 * 60 * 60 * 1000) return 'week'
      return 'earlier'
    }

    function Panel () {
      const [tab, setTab] = React.useState('get')
      const [input, setInput] = React.useState('')
      const [loading, setLoading] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [post, setPost] = React.useState(null)
      const [items, setItems] = React.useState([])
      const [selected, setSelected] = React.useState({})
      const [videoNote, setVideoNote] = React.useState('')
      const [dir, setDir] = React.useState('')
      const [note, setNote] = React.useState('')
      const [error, setError] = React.useState('')
      const [done, setDone] = React.useState(null)
      const [failedThumbs, setFailedThumbs] = React.useState({})
      const [recent, setRecent] = React.useState(null)
      const [recentError, setRecentError] = React.useState('')
      const [opening, setOpening] = React.useState('')

      function loadRecent () {
        getJson(API_RECENT).then(function (res) {
          if (!res || res.ok !== true) {
            setRecentError(res && res.message ? String(res.message) : t('cantReadHistory'))
            setRecent([])
            return
          }
          setRecentError('')
          setRecent(Array.isArray(res.items) ? res.items : [])
        }, function (e) {
          setRecentError(t('cantReadHistory') + '：' + String((e && e.message) || e))
          setRecent([])
        })
      }

      // 打开面板就看一眼已经存了什么，不必先贴地址。
      React.useEffect(function () { loadRecent() }, [])

      function openDir (item) {
        setOpening(item.dir)
        getJson(API_OPEN, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: item.dir }),
        }).then(function (res) {
          setOpening('')
          if (!res || res.ok !== true) setRecentError(res && res.message ? String(res.message) : t('cantOpen'))
          else setRecentError('')
        }, function (e) {
          setOpening('')
          setRecentError(t('cantOpen') + '：' + String((e && e.message) || e))
        })
      }

      function read () {
        const url = input.trim()
        if (url === '') { setError(t('needUrl')); return }
        setLoading(true)
        setError('')
        setNote('')
        setDone(null)
        setPost(null)
        setItems([])
        setSelected({})
        setVideoNote('')
        setFailedThumbs({})
        getJson(API_LIST + encodeURIComponent(url)).then(function (res) {
          setLoading(false)
          if (!res || res.ok !== true) {
            setError(res && res.message ? String(res.message) : t('cantRead'))
            return
          }
          const list = Array.isArray(res.items) ? res.items : (Array.isArray(res.gifs) ? res.gifs : [])
          setPost(res.post || null)
          setItems(list)
          // 一进来就全选：绝大多数情况是「我都要」，取消个别比一个个点更省事。
          const all = {}
          for (const it of list) all[it.id] = true
          setSelected(all)
          setVideoNote(res.video && res.video.ok !== true ? String(res.video.why || '') : '')
          setDir(String(res.dir || ''))
          setNote(String(res.note || ''))
        }, function (e) {
          setLoading(false)
          setError(t('hostFailed') + String((e && e.message) || e))
        })
      }

      /**
       * 下载。
       *
       * `plan.all` 明确表示「全下」—— 即使地址里带 /video/2 也全下。
       * `plan.indexes` 是多选。两者都不给才按地址里的编号。
       */
      function save (plan) {
        const url = input.trim()
        if (url === '') return
        const body = { url: url }
        if (plan && plan.all === true) body.all = true
        if (plan && Array.isArray(plan.indexes)) body.indexes = plan.indexes
        if (plan && plan.label !== undefined) body.label = String(plan.label)
        setSaving(true)
        setError('')
        setDone(null)
        getJson(API_SAVE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function (res) {
          setSaving(false)
          if (!res || res.ok !== true) {
            setError(res && res.message ? String(res.message) : t('failed'))
            if (res && Array.isArray(res.failed) && res.failed.length > 0) setNote(String(res.message || ''))
            return
          }
          setDone({ saved: Array.isArray(res.saved) ? res.saved : [], dir: String(res.dir || '') })
          if (res.dir) setDir(String(res.dir))
          setNote(String(res.message || ''))
          // 刚下完的那些应该立刻出现在「已下载」里。
          loadRecent()
        }, function (e) {
          setSaving(false)
          setError(t('hostFailed') + String((e && e.message) || e))
        })
      }

      const busy = loading || saving

      // ── 下载区 ──────────────────────────────────────────────
      const selectedCount = items.filter(function (it) { return selected[it.id] === true }).length
      const allSelected = items.length > 0 && selectedCount === items.length

      function toggle (id) {
        setSelected(function (prev) {
          const next = Object.assign({}, prev)
          next[id] = next[id] !== true
          return next
        })
      }

      function toggleAll () {
        if (allSelected) { setSelected({}); return }
        const next = {}
        for (const it of items) next[it.id] = true
        setSelected(next)
      }

      const cells = items.map(function (it) {
        const thumbFailed = failedThumbs[it.id] === true
        const on = selected[it.id] === true
        const kindLabel = it.kind === 'gif' ? 'GIF' : (it.kind === 'photo' ? t('kindPhoto') : t('kindVideo'))
        return el('div', {
          key: it.id,
          className: 'dsxxg-cell' + (on ? ' dsxxg-cell-on' : ''),
          onClick: function () { if (!busy) toggle(it.id) },
          role: 'checkbox',
          'aria-checked': on,
          tabIndex: 0,
          title: it.url,
          onKeyDown: function (event) {
            if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); toggle(it.id) }
          },
        }, [
          el('span', { key: 'c', className: 'dsxxg-check' }, [on ? '✓' : '']),
          el('span', { key: 'k', className: 'dsxxg-kind' }, [kindLabel]),
          thumbFailed || it.thumb === ''
            ? el('div', { key: 'ph', className: 'dsxxg-shot-empty' }, [t('noPreview')])
            : el('img', {
              key: 'img',
              className: 'dsxxg-shot',
              src: it.thumb,
              alt: '',
              loading: 'lazy',
              decoding: 'async',
              onError: function () {
                setFailedThumbs(function (prev) {
                  const next = Object.assign({}, prev)
                  next[it.id] = true
                  return next
                })
              },
            }),
          el('div', { key: 'm', className: 'dsxxg-meta' }, [
            el('span', { key: 'i', className: 'dsxxg-idx' }, ['#' + String(it.index)]),
            el('span', { key: 's', className: 'dsxxg-dims' }, [it.width > 0 && it.height > 0 ? it.width + '×' + it.height : '']),
          ]),
        ])
      })

      const getPane = [
        el('div', { key: 'form', className: 'dsxxg-form' }, [
          el('input', {
            key: 'i',
            className: 'dsxxg-input',
            value: input,
            placeholder: t('placeholder'),
            spellCheck: false,
            'aria-label': t('placeholder'),
            onChange: function (event) { setInput(event.target.value) },
            onKeyDown: function (event) {
              if (event.key === 'Enter' && !busy) read()
            },
          }),
          el('button', {
            key: 'b',
            className: 'dsxxg-btn dsxxg-btn-p',
            disabled: busy,
            onClick: read,
          }, [loading ? t('reading') : t('read')]),
        ]),
      ]

      if (post !== null) {
        getPane.push(el('div', { key: 'post', className: 'dsxxg-post' }, [
          el('div', { key: 'w', className: 'dsxxg-who' }, ['@' + String(post.user || '')]),
          String(post.text || '') === '' ? null : el('div', { key: 't', className: 'dsxxg-text' }, [String(post.text)]),
        ]))

        getPane.push(el('div', { key: 'bar', className: 'dsxxg-form' }, [
          el('button', {
            key: 'pick',
            className: 'dsxxg-btn',
            disabled: busy || items.length === 0,
            onClick: toggleAll,
          }, [allSelected ? t('unselectAll') : t('selectAll')]),
          el('button', {
            key: 'all',
            className: 'dsxxg-btn dsxxg-btn-p',
            disabled: busy || selectedCount === 0,
            onClick: function () {
              const picked = items.filter(function (it) { return selected[it.id] === true }).map(function (it) { return it.index })
              // 全选时用 all:true —— 这样即使地址里带 /video/2 也真的全下。
              if (picked.length === items.length) save({ all: true })
              else save({ indexes: picked })
            },
          }, [saving ? t('saving') : (t('saveSel') + String(selectedCount) + t('unitCount') + '）')]),
          el('button', {
            key: 'again',
            className: 'dsxxg-btn',
            disabled: busy,
            onClick: function () {
              setPost(null); setItems([]); setSelected({}); setDone(null)
              setInput(''); setNote(''); setVideoNote('')
            },
          }, [t('again')]),
        ]))

        getPane.push(el('div', { key: 'grid', className: 'dsxxg-grid' }, cells))

        if (items.length === 0) {
          getPane.push(el('div', { key: 'none', className: 'dsxxg-note dsxxg-muted' }, [t('emptyPost')]))
        }
        if (videoNote !== '') {
          getPane.push(el('div', { key: 'vid', className: 'dsxxg-note dsxxg-muted' }, [videoNote]))
        }
        if (dir !== '') {
          getPane.push(el('div', { key: 'dir', className: 'dsxxg-note dsxxg-muted' }, [
            t('where'),
            el('span', { key: 'p', className: 'dsxxg-path' }, [dir]),
          ]))
        }
      } else if (!busy && error === '') {
        getPane.push(el('div', { key: 'hint', className: 'dsxxg-note dsxxg-muted' }, [t('hint')]))
      }

      if (note !== '' && error === '') {
        getPane.push(el('div', { key: 'note', className: 'dsxxg-note dsxxg-muted' }, [note]))
      }
      if (done !== null) {
        const n = done.saved.length
        getPane.push(el('div', { key: 'done', className: 'dsxxg-note dsxxg-ok' }, [
          n === 1 ? t('savedOne') : (t('savedN') + String(n) + t('savedSuffix')),
          el('button', {
            key: 'open',
            className: 'dsxxg-btn dsxxg-btn-q',
            onClick: function () { openDir({ dir: String(done.dir || dir) }) },
          }, [t('reveal')]),
        ]))
      }
      if (error !== '') {
        getPane.push(el('div', { key: 'err', className: 'dsxxg-note dsxxg-err' }, [error]))
      }

      // ── 已下载区 ────────────────────────────────────────────
      const listPane = []
      if (recentError !== '') {
        listPane.push(el('div', { key: 'e', className: 'dsxxg-note dsxxg-err' }, [recentError]))
      }
      if (recent === null) {
        listPane.push(el('div', { key: 'l', className: 'dsxxg-note dsxxg-muted' }, [t('readingHistory')]))
      } else if (recent.length === 0) {
        listPane.push(el('div', { key: 'empty', className: 'dsxxg-empty' }, [
          el('div', { key: 't', className: 'dsxxg-empty-t' }, [t('emptyList')]),
          el('div', { key: 's' }, [t('emptyListSub')]),
        ]))
      } else {
        // 服务端已按时间倒序，这里只分组，不再重排。
        const byGroup = new Map()
        for (const item of recent) {
          const g = groupOf(item.at)
          if (!byGroup.has(g)) byGroup.set(g, [])
          byGroup.get(g).push(item)
        }
        const blocks = []
        for (const spec of GROUPS) {
          const rows = byGroup.get(spec.key)
          if (rows === undefined) continue
          blocks.push(el('div', { key: 'g-' + spec.key, className: 'dsxxg-grp' }, [
            el('div', { key: 'h', className: 'dsxxg-grp-h' }, [t(spec.key)]),
            el('div', { key: 'c', className: 'dsxxg-card' }, rows.map(function (item) {
              const isOpen = opening === item.dir
              return el('div', { key: item.dir, className: 'dsxxg-row' }, [
                el('button', {
                  key: 'm',
                  className: 'dsxxg-row-main',
                  title: item.dir,
                  onClick: function () { openDir(item) },
                }, [
                  el('span', { key: 't', className: 'dsxxg-row-t' }, [
                    el('span', { key: 'id', className: 'dsxxg-row-id' }, [t('post') + String(item.postId)]),
                    el('span', { key: 'n', className: 'dsxxg-row-n' }, [String(item.count) + t('gifCount')]),
                  ]),
                  el('span', { key: 's', className: 'dsxxg-row-s' }, [
                    el('span', { key: 'w' }, [whenText(item.at)]),
                    el('span', { key: 'd1', className: 'dsxxg-dot' }, ['·']),
                    el('span', { key: 'z' }, [sizeText(item.bytes)]),
                  ]),
                ]),
                el('button', {
                  key: 'o',
                  className: 'dsxxg-btn',
                  disabled: isOpen,
                  onClick: function () { openDir(item) },
                }, [isOpen ? t('opening') : t('reveal')]),
              ])
            })),
          ]))
        }
        listPane.push(el('div', { key: 'list', className: 'dsxxg-list' }, blocks))
      }

      const paneStyle = { display: 'flex', flexDirection: 'column', gap: '12px', flex: 1, minHeight: 0 }

      return el('div', { className: 'dsxxg-root' }, [
        el('div', { key: 'wrap', className: 'dsxxg-wrap' }, [
          el('div', { key: 'head', className: 'dsxxg-head' }, [
            el('div', { key: 't', className: 'dsxxg-title' }, [t('title')]),
            el('div', { key: 's', className: 'dsxxg-sub' }, [t('subtitle')]),
          ]),
          el('div', { key: 'seg', className: 'dsxxg-seg', role: 'tablist' }, [
            el('button', {
              key: 'get',
              className: 'dsxxg-seg-i',
              role: 'tab',
              'aria-selected': tab === 'get',
              onClick: function () { setTab('get') },
            }, [t('tabGet')]),
            el('button', {
              key: 'own',
              className: 'dsxxg-seg-i',
              role: 'tab',
              'aria-selected': tab === 'own',
              onClick: function () {
                setTab('own')
                loadRecent()
              },
            }, [t('tabOwn') + (recent !== null && recent.length > 0 ? '（' + String(recent.length) + '）' : '')]),
          ]),
          tab === 'get'
            ? el('div', { key: 'pane-get', style: paneStyle }, getPane)
            : el('div', { key: 'pane-own', style: paneStyle }, listPane),
        ]),
      ])
    }

    function View () {
      return el('section', {
        className: 'dsxxg-page',
        style: { height: '100%', display: 'flex', flexDirection: 'column' },
        'aria-label': 'X GIF',
      }, [el(Panel)])
    }

    function Icon (props) {
      const size = props && typeof props.size === 'number' ? props.size : 20
      return el('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      }, [
        el('rect', { key: 'r', x: 3, y: 4, width: 18, height: 16, rx: 2.5 }),
        el('path', { key: 'p', d: 'M3 15.5 8 11l4 3.5 2.5-2 4.5 4' }),
        el('circle', { key: 'c', cx: 9, cy: 8, r: 1.2, fill: 'currentColor', stroke: 'none' }),
        el('path', { key: 'd', d: 'M12 18.5v3M9.5 19.5h5' }),
      ])
    }

    const inject = ['slots', 'locale']

    function apply (ctx) {
      ctx.effect(() => insertCss(), 'dsh-xgif: styles')

      // 把模块作用域的 translate 接到 locale 服务上。整个 locale 服务可能不在
      // （注入没到位、或宿主版本没有它），所以每一步都要容错 —— 拿不到就退回
      // 键名，绝不能让异常冒到渲染里变成白屏。
      const locale = ctx.locale
      if (locale !== undefined && locale !== null && typeof locale.bind === 'function') {
        ctx.effect(() => locale.register(NS, DICTS), 'dsh-xgif: dictionaries')
        const bound = locale.bind(NS)
        translate = function (key) {
          try {
            const got = bound(key)
            return typeof got === 'string' && got !== '' ? got : key
          } catch (e) {
            return key
          }
        }
      }

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: 'dsh-xgif',
      }, View))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: 'dsh-xgif',
        order: 27,
        label: () => t('title'),
      }, Icon))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
