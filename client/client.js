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
    const API_PROGRESS = '/dsh-xgif/progress'
    const API_FILES = '/dsh-xgif/files'
    const API_FILE = '/dsh-xgif/file?dir='

    /**
     * 面板状态。
     *
     * 刻意放在模块作用域而不是 useState：切到聊天 tab 再切回来时，React 会把
     * 这个面板整个卸载重建，组件内的 state 全丢。挂在这里，重建后接着用上次
     * 的内容 —— 贴过的地址、列出来的媒体、勾选项、下载进度都还在。
     *
     * 只在 `apply` 里重置一次（插件重新加载时），不在组件挂载时重置。
     */
    const store = {
      tab: 'get',
      input: '',
      post: null,
      items: [],
      selected: {},
      dir: '',
      note: '',
      videoNote: '',
      error: '',
      job: null,
      done: null,
      recent: null,
      recentError: '',
      opening: '',
    }

    /** 正在轮询下载进度的定时器；同一时刻只留一个。 */
    let poller = null

    function stopPolling () {
      if (poller !== null) {
        clearTimeout(poller)
        poller = null
      }
    }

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
        subtitle: '把 X 贴子里的 GIF、图片、视频存到本地',
        tabGet: '下载',
        tabOwn: '已下载',
        placeholder: 'https://x.com/某人/status/1234567890/video/2',
        hint: '默认全选，点格子可以取消；地址带 /video/2 也不影响全下',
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
        progRunning: '正在下载 ',
        progDone: '下载完成',
        copyClip: '复制',
        copiedReal: '已复制文件，可粘贴到支持文件的应用',
        copyRealFailed: '文件复制失败；未改为复制路径或静态图片',
        more: '更多操作',
        cancel: '取消',
        confirmFile: '删除这个文件？',
        confirmPost: '删除这条贴子的全部文件？',
        deleteWarning: '将从本地永久删除，无法撤销。',
        confirmDelete: '永久删除',
        filesCount: ' 个文件',
        copyFile: '复制一份',
        rename: '改名',
        deleteFile: '删除',
        deletePost: '删掉这条贴子的全部文件',
        saveToDisk: '另存到…',
        copiedClip: '已复制到剪贴板',
        copiedFile: '已复制一份',
        renamedFile: '已改名',
        deletedFile: '已删除',
        deletedPost: '已删掉这条贴子的文件',
        copyFailed: '复制失败',
        pickPost: '选择一个集合查看媒体',
        backGallery: '返回画廊',
        collection: '媒体集合',
        leadTitle: '留住喜欢的每一帧',
        leadSub: '粘贴 X 贴子链接，保存原始 GIF、图片与视频。',
        lead1: '把贴子地址粘进上面的框 —— 从 X 分享菜单复制的就行',
        lead2: '按「读一下」，这条贴里的内容会列成格子，默认全选',
        lead3: '按「下载所选」开下，存好的会进「已下载」，在那儿就能预览和整理',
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
        emptyListSub: '在「下载」里贴一条贴子地址，存下来的媒体会出现在这里',
        emptyPost: '这条贴子里没有可下载媒体',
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
        subtitle: 'Save the GIFs, photos and videos inside an X post',
        tabGet: 'Download',
        tabOwn: 'Downloaded',
        placeholder: 'https://x.com/someone/status/1234567890/video/2',
        hint: 'Every tile starts selected — click to drop one. An address ending in /video/2 still downloads all.',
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
        progRunning: 'Downloading ',
        progDone: 'Download complete',
        copyClip: 'Copy',
        copiedReal: 'File copied. Paste into an app that accepts files.',
        copyRealFailed: 'File copy failed. No path or still image was substituted.',
        more: 'More actions',
        cancel: 'Cancel',
        confirmFile: 'Delete this file?',
        confirmPost: 'Delete every file in this post?',
        deleteWarning: 'Files will be permanently deleted from local storage. This cannot be undone.',
        confirmDelete: 'Delete permanently',
        filesCount: ' files',
        copyFile: 'Duplicate',
        rename: 'Rename',
        deleteFile: 'Delete',
        deletePost: 'Delete every file in this post',
        saveToDisk: 'Save as…',
        copiedClip: 'Copied to the clipboard',
        copiedFile: 'Duplicated',
        renamedFile: 'Renamed',
        deletedFile: 'Deleted',
        deletedPost: 'Deleted this post\'s files',
        copyFailed: 'Copy failed',
        pickPost: 'Choose a collection to view its media',
        backGallery: 'Back to gallery',
        collection: 'Media collection',
        leadTitle: 'Keep the moments you love',
        leadSub: 'Paste an X post link to save original GIFs, photos and videos.',
        lead1: 'Paste a post address above, copied straight from X\'s share menu',
        lead2: 'Press Read post to list everything in it, selected by default',
        lead3: 'Press Download selected; finished files land under Downloaded, where you can preview and manage them',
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
        emptyListSub: 'Paste a post address under Download and its media will show up here',
        emptyPost: 'This post has no downloadable media',
        gifCount: ' files',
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
      '.dsxxg-root{container-type:inline-size;position:relative;isolation:isolate;display:flex;flex-direction:column;height:100%;min-height:0;font-family:' + FONT + ';font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;color:var(--dsw-alias-label-primary)}',
      '.dsxxg-wrap{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:auto minmax(0,1fr);height:100%;min-height:0;gap:20px;padding:16px 20px 20px;box-sizing:border-box}',
      '.dsxxg-head{display:flex;flex-direction:column;gap:3px;flex:none}',
      '.dsxxg-title{font-size:18px;font-weight:600;letter-spacing:-.025em}',
      '.dsxxg-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-pane{display:flex;flex-direction:column;gap:14px;min-height:0;min-width:0;grid-column:1/-1;overflow:auto}',
      '.dsxxg-pane-own{overflow:hidden}',
      '.dsxxg-pane-get-empty{justify-content:safe center;align-items:center;padding-bottom:32px;box-sizing:border-box}',
      '.dsxxg-pane-get-empty>.dsxxg-form{width:100%;max-width:560px;order:1}',
      '.dsxxg-pane-get-empty>.dsxxg-note{order:2;max-width:560px}',

      // 分段控件
      '.dsxxg-seg{align-self:center;display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);flex:none}',
      '.dsxxg-seg-i{min-height:32px;flex:1;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12.5px;font-weight:500;padding:5px 10px;cursor:pointer;transition:background .14s,color .14s,box-shadow .14s;white-space:nowrap}',
      '.dsxxg-seg-i:hover{color:var(--dsw-alias-label-primary)}',
      '.dsxxg-seg-i[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.12)}',
      '.dsxxg-seg-i:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',

      // 输入行
      '.dsxxg-form{display:flex;gap:8px;flex:none;align-items:center;flex-wrap:wrap}',
      '.dsxxg-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;color:inherit;font-size:13px;font-family:inherit;outline:none;transition:border-color .14s,box-shadow .14s}',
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
      '.dsxxg-err{color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-ok{color:var(--dsw-alias-state-success-primary)}',
      '.dsxxg-muted{color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-path{font-family:' + MONO + ';font-size:11px;word-break:break-all;color:var(--dsw-alias-label-secondary)}',

      // 贴子信息
      '.dsxxg-post{flex:none;display:flex;flex-direction:column;gap:3px;padding:2px 0}',
      '.dsxxg-who{font-size:13px;font-weight:600}',
      '.dsxxg-text{font-size:13px;line-height:1.55;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;max-height:4.7em;overflow:auto}',

      // GIF 格子
      '.dsxxg-grid{flex:0 0 auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(160px,100%),1fr));gap:12px;align-content:start;padding:2px 2px 6px}',
      '.dsxxg-cell{position:relative;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;transition:border-color .14s,transform .14s;cursor:pointer}',
      '.dsxxg-cell:hover{border-color:var(--dsw-alias-brand-primary);transform:translateY(-1px)}',
      '.dsxxg-cell:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsxxg-cell-on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}',
      '.dsxxg-check{position:absolute;top:6px;left:6px;width:18px;height:18px;border-radius:50%;border:1.5px solid rgba(255,255,255,.9);background:rgba(0,0,0,.45);color:#fff;font-size:12px;line-height:16px;text-align:center;font-weight:700;z-index:2}',
      '.dsxxg-cell-on .dsxxg-check{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.dsxxg-kind{position:absolute;top:6px;right:6px;font-size:10px;font-weight:600;letter-spacing:.02em;padding:1px 6px;border-radius:5px;background:rgba(0,0,0,.55);color:#fff;z-index:2;pointer-events:none}',
      '.dsxxg-shot{width:100%;aspect-ratio:1/1;object-fit:cover;display:block;background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-shot-empty{width:100%;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);font-size:11px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-idx{font-weight:600;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums}',
      '.dsxxg-dims{font-variant-numeric:tabular-nums;font-family:' + MONO + ';font-size:10.5px}',
      '.dsxxg-cell-btn{position:absolute;inset:auto 6px 28px auto;border-radius:7px;border:1px solid rgba(255,255,255,.24);background:rgba(0,0,0,.6);color:#fff;font-size:11px;padding:3px 9px;cursor:pointer;font-family:inherit;opacity:0;transition:opacity .14s}',
      '.dsxxg-cell:hover .dsxxg-cell-btn,.dsxxg-cell:focus-within .dsxxg-cell-btn{opacity:1}',
      '.dsxxg-cell-btn:focus-visible{opacity:1;outline:2px solid #fff;outline-offset:1px}',

      // Artwork-first collection sheet. No permanent second sidebar.
      '.dsxxg-gallery{flex:1;display:flex;flex-direction:column;gap:28px;padding:5px 5px 20px;min-width:0;min-height:0;overflow:auto}',
      '.dsxxg-gallery[hidden]{display:none}',
      '.dsxxg-detail{flex:1;min-width:0;min-height:0;overflow:auto;padding:3px}',
      '.dsxxg-grp{display:flex;flex-direction:column;gap:12px}',
      '.dsxxg-grp-h{margin:0;font-size:17px;font-weight:600;letter-spacing:-.02em}',
      '.dsxxg-card{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(174px,100%),1fr));gap:20px 12px}',
      '.dsxxg-item{display:flex;flex-direction:column;gap:9px;padding:0;border:0;border-radius:10px;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer;min-width:0;width:100%}',
      '.dsxxg-item:hover .dsxxg-item-cover{filter:brightness(.94)}',
      '.dsxxg-item:active .dsxxg-item-cover{transform:scale(.985)}',
      '.dsxxg-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:4px}',
      '.dsxxg-item-cover{position:relative;width:100%;aspect-ratio:1;flex:none;border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);display:flex;align-items:center;justify-content:center;transition:filter .14s,transform .14s}',
      '.dsxxg-item-cover img,.dsxxg-item-cover video{width:100%;height:100%;object-fit:cover;display:block}',
      '.dsxxg-item-cover video{pointer-events:none}',
      '.dsxxg-item-play{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;height:100%;font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-item-badge{position:absolute;left:8px;bottom:8px;display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border-radius:999px;background:rgba(20,20,20,.55);color:#fff;font-size:11px;line-height:1.2;pointer-events:none}',
      '.dsxxg-item-count{position:absolute;bottom:8px;right:8px;padding:2px 7px;border-radius:5px;background:rgba(0,0,0,.65);color:#fff;font-size:12px;font-weight:500}',
      '.dsxxg-item-text{width:100%;min-width:0;display:flex;flex-direction:column;gap:3px}',
      '.dsxxg-item-id{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dsxxg-item-sub{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;gap:5px;align-items:center;flex-wrap:wrap}',
      '.dsxxg-row-n{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.dsxxg-dot{opacity:.45}',
      '.dsxxg-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12.5px;text-align:center;padding:24px}',
      '.dsxxg-empty-t{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}',

      // 详情：标题、预览台、动作、文件网格
      '.dsxxg-detail-inner{display:flex;flex-direction:column;gap:14px;min-height:100%;min-width:0}',
      '.dsxxg-back{align-self:flex-start;color:var(--dsw-alias-brand-primary)}',
      '.dsxxg-detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex:none}',
      '.dsxxg-detail-title{display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.dsxxg-detail-id{font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
      '.dsxxg-detail-sub{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;gap:5px;align-items:center;flex-wrap:wrap}',
      '.dsxxg-detail-tools{display:flex;gap:6px;flex:none}',
      // Preview grows with available panel height, never with source dimensions.
      '.dsxxg-stage{flex:1 0 200px;min-height:200px;position:relative;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);border-radius:10px;overflow:hidden}',
      '.dsxxg-stage-media{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:contain}',
      '.dsxxg-detail-bar{display:flex;align-items:baseline;gap:8px;min-width:0;flex:none}',
      '.dsxxg-detail-file{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:' + MONO + '}',
      '.dsxxg-detail-actions{position:relative;display:flex;gap:6px;flex-wrap:wrap;flex:none}',
      '.dsxxg-input-sm{padding:4px 8px;font-size:12px;flex:1;min-width:0}',
      '.dsxxg-files{flex:none;display:flex;gap:8px;overflow-x:auto;padding:5px 3px 8px}',
      '.dsxxg-tile{flex:0 0 72px;height:72px;position:relative;aspect-ratio:1/1;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);cursor:pointer;display:flex;align-items:center;justify-content:center}',
      '.dsxxg-tile:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.dsxxg-tile:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsxxg-tile-on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}',
      '.dsxxg-tile img,.dsxxg-tile video{width:100%;height:100%;object-fit:cover;display:block}',
      '.dsxxg-tile-play{font-size:16px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-tile-kind{position:absolute;left:4px;bottom:4px;font-size:10px;font-weight:600;padding:0 4px;border-radius:4px;background:rgba(0,0,0,.6);color:#fff;pointer-events:none}',
      '.dsxxg-btn-danger{color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-btn-danger:hover:not(:disabled){background:color-mix(in srgb,currentColor 12%,transparent);border-color:transparent;color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-lead{flex:none;box-sizing:border-box;width:100%;max-width:560px;display:flex;flex-direction:column;align-items:stretch;gap:10px;text-align:left;padding:20px 0 12px}',
      '.dsxxg-lead-icon{display:none}',
      '.dsxxg-lead-title{font-size:23px;font-weight:600;letter-spacing:-.035em;line-height:1.25}',
      '.dsxxg-lead-sub{font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '@container (max-width:520px){.dsxxg-wrap{padding:14px 14px 16px;gap:16px;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.dsxxg-head{display:none}.dsxxg-seg{justify-self:start}.dsxxg-pane{grid-row:2}.dsxxg-card{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 10px}.dsxxg-grp-h{font-size:16px}.dsxxg-detail-head{flex-wrap:wrap}.dsxxg-detail-tools{margin-left:auto}.dsxxg-detail-file{font-family:inherit}}',
      '@container (max-width:340px){.dsxxg-form>.dsxxg-input{flex-basis:100%}.dsxxg-form>.dsxxg-btn-p{width:100%}.dsxxg-card{grid-template-columns:minmax(0,1fr)}.dsxxg-detail-tools{margin-left:0}.dsxxg-detail-actions{flex-wrap:wrap}}',
      '.dsxxg-flash{flex:none;align-self:flex-start;font-size:12px;padding:3px 9px;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-primary))}',

      // 进度
      '.dsxxg-prog{flex:none;display:flex;flex-direction:column;gap:5px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1)}',
      '.dsxxg-prog-head{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}',
      '.dsxxg-prog-pct{font-variant-numeric:tabular-nums;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dsxxg-bar{height:5px;border-radius:3px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.dsxxg-bar-fill{height:100%;border-radius:3px;background:var(--dsw-alias-brand-primary);transition:width .2s ease-out}',
      '.dsxxg-cell-busy{border-color:var(--dsw-alias-brand-primary)}',
      '.dsxxg-cell-done{border-color:var(--dsw-alias-state-success-primary,var(--dsw-alias-border-l1))}',
      '.dsxxg-cell-fail{border-color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-cell-bar{position:absolute;left:0;right:0;bottom:19px;height:3px;background:rgba(0,0,0,.35)}',
      '.dsxxg-cell-bar-fill{height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease-out}',
      '.dsxxg-cell-mark{position:absolute;top:6px;right:34px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#2f9e44);color:#fff;font-size:11px;line-height:16px;text-align:center;font-weight:700;z-index:2}',
      '.dsxxg-cell-mark-bad{background:var(--dsw-alias-state-error-primary)}',

      // 已下载：缩略图条与预览
      '.dsxxg-btn-danger{color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-btn-danger:hover:not(:disabled){background:color-mix(in srgb,currentColor 12%,transparent);border-color:transparent;color:var(--dsw-alias-state-error-primary)}',
      '.dsxxg-input-sm{padding:4px 8px;font-size:12px;flex:1;min-width:0}',
      // Native disclosure keeps uncommon actions out of the primary toolbar.
      '.dsxxg-more{position:relative;align-self:flex-start}',
      '.dsxxg-more[open]{flex-basis:100%;min-width:0}',
      '.dsxxg-more summary{list-style:none;min-height:34px;box-sizing:border-box;display:flex;align-items:center;gap:8px}',
      '.dsxxg-more summary::-webkit-details-marker{display:none}',
      '.dsxxg-more-actions{box-sizing:border-box;display:flex;flex-direction:column;gap:2px;width:100%;max-width:300px;margin-top:8px;padding:6px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px}',
      '.dsxxg-more-actions .dsxxg-btn{text-align:left;white-space:normal;border-color:transparent;background:transparent;padding:8px 10px}',
      '.dsxxg-more-actions .dsxxg-btn-danger:last-child{border-top:1px solid var(--dsw-alias-border-l1);border-radius:0 0 6px 6px;margin-top:4px;padding-top:12px}',
      '.dsxxg-modal-backdrop{position:absolute;inset:0;z-index:50;background:color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}',
      '.dsxxg-modal{width:100%;max-width:380px;max-height:100%;overflow:auto;box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:16px;padding:24px;box-shadow:0 16px 60px rgba(0,0,0,.2)}',
      '.dsxxg-modal h2{font-size:17px;line-height:1.4;margin:0 0 12px;font-weight:600;letter-spacing:-.02em}',
      '.dsxxg-modal p{font-size:13px;color:var(--dsw-alias-label-secondary);margin:12px 0 24px}',
      '.dsxxg-delete-target{font-size:12px;overflow-wrap:anywhere;padding:10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsxxg-modal-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}',
      '.dsxxg-modal .dsxxg-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1)}',
      '@media(prefers-reduced-motion:reduce){.dsxxg-root *{transition:none!important;animation:none!important}}',
    ].join('\n')

    /**
     * 注入样式。
     *
     * id 里带版本号：改版之后旧 <style> 还在页面上（插件热重载不会清），
     * 不带版本就会两套规则打架，看到的是改了却没生效。新 id 一插，顺手把
     * 之前版本的删掉。
     */
    const CSS_ID = 'dsh-xgif/styles.css?v1.4.1'

    function insertCss () {
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_ID) + ']') !== null) return
      for (const stale of document.querySelectorAll('style[data-plugin-css^="dsh-xgif/styles.css"]')) {
        stale.remove()
      }
      const tag = document.createElement('style')
      tag.setAttribute('data-plugin-css', CSS_ID)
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

    /**
     * 文件在浏览器里能不能直接当图看。
     *
     * 视频用 <video>，其余用 <img> —— 两者都能直接指着 Host 的文件路由播放，
     * 不必先下载到临时目录。
     */
    function fileUrl (dir, name) {
      return API_FILE + encodeURIComponent(dir) + '&name=' + encodeURIComponent(name)
    }

    function isVideoName (name) {
      return /\.(mp4|mov|m4v)$/i.test(String(name))
    }

    /**
     * 画廊与缩略条里的视频首帧。
     *
     * 浏览器自己解码第一帧，不依赖 ffmpeg，也不把原始 MP4 批量转码。
     * `#t=0.001` 让浏览器在元数据加载后显示开头附近的一帧；只读元数据、
     * 静音、不挂 controls，点击事件仍交给外围的格子按钮。解码失败时父级
     * 退回文字占位，破图/黑框不会冒充封面。
     */
    function VideoFrame (props) {
      return el('video', {
        className: props.className,
        src: props.src + '#t=0.001',
        preload: 'metadata',
        muted: true,
        playsInline: true,
        tabIndex: -1,
        'aria-hidden': 'true',
        disablePictureInPicture: true,
        onLoadedData: props.onLoaded,
        onError: props.onError,
      })
    }

    function percent (got, total) {
      if (!(total > 0)) return 0
      return Math.max(0, Math.min(100, Math.round((got / total) * 100)))
    }

    /* Panel */
    function Panel () {
      // 用 store 里的值做初值：组件被卸载重建时（切 tab），内容接着上次的。
      const [tab, setTabRaw] = React.useState(store.tab)
      const [input, setInputRaw] = React.useState(store.input)
      const [post, setPostRaw] = React.useState(store.post)
      const [items, setItemsRaw] = React.useState(store.items)
      const [selected, setSelectedRaw] = React.useState(store.selected)
      const [videoNote, setVideoNoteRaw] = React.useState(store.videoNote)
      const [dir, setDirRaw] = React.useState(store.dir)
      const [note, setNoteRaw] = React.useState(store.note)
      const [error, setErrorRaw] = React.useState(store.error)
      const [job, setJobRaw] = React.useState(store.job)
      const [done, setDoneRaw] = React.useState(store.done)
      const [recent, setRecentRaw] = React.useState(store.recent)
      const [recentError, setRecentErrorRaw] = React.useState(store.recentError)
      const [opening, setOpeningRaw] = React.useState(store.opening)
      const [loading, setLoading] = React.useState(false)
      const [busyFiles, setBusyFiles] = React.useState('')
      const [preview, setPreview] = React.useState(null)
      const [renaming, setRenaming] = React.useState('')
      const [renameText, setRenameText] = React.useState('')
      const [failedThumbs, setFailedThumbs] = React.useState({})
      const [videoFallback, setVideoFallback] = React.useState({})
      const [flash, setFlash] = React.useState('')
      /** 待确认的删除：{ kind, item, file }。null 表示没有在问。 */
      const [asking, setAsking] = React.useState(null)
      const galleryOpener = React.useRef(null)
      const galleryNodes = React.useRef(new Map())
      const galleryContainer = React.useRef(null)
      const backButton = React.useRef(null)

      function closePreview () {
        setPreview(null)
        setRenaming('')
      }

      function videoKey (dir, name) {
        return String(dir) + '\n' + String(name)
      }

      function coverError (dir, name) {
        setVideoFallback(function (prev) {
          const next = Object.assign({}, prev)
          next[videoKey(dir, name)] = true
          return next
        })
      }

      React.useEffect(function () {
        if (tab !== 'own') return
        if (preview !== null) {
          if (backButton.current) backButton.current.focus()
        } else if (galleryOpener.current !== null) {
          const target = galleryNodes.current.get(galleryOpener.current) || galleryContainer.current
          if (target) target.focus({ preventScroll: true })
        }
      }, [preview === null, tab])

      // 每个 setter 都顺手写回 store，保证「卸载后重建」拿得到最新值。
      const wrap = (setter, key) => (value) => {
        setter((prev) => {
          const next = typeof value === 'function' ? value(prev) : value
          store[key] = next
          return next
        })
      }
      const setTab = wrap(setTabRaw, 'tab')
      const setInput = wrap(setInputRaw, 'input')
      const setPost = wrap(setPostRaw, 'post')
      const setItems = wrap(setItemsRaw, 'items')
      const setSelected = wrap(setSelectedRaw, 'selected')
      const setVideoNote = wrap(setVideoNoteRaw, 'videoNote')
      const setDir = wrap(setDirRaw, 'dir')
      const setNote = wrap(setNoteRaw, 'note')
      const setError = wrap(setErrorRaw, 'error')
      const setJob = wrap(setJobRaw, 'job')
      const setDone = wrap(setDoneRaw, 'done')
      const setRecent = wrap(setRecentRaw, 'recent')
      const setRecentError = wrap(setRecentErrorRaw, 'recentError')
      const setOpening = wrap(setOpeningRaw, 'opening')

      function loadRecent (options) {
        return getJson(API_RECENT).then(function (res) {
          if (!res || res.ok !== true) {
            setRecentError(res && res.message ? String(res.message) : t('cantReadHistory'))
            setRecent([])
            return
          }
          if (!options || !options.keepError) setRecentError('')
          const next = Array.isArray(res.items) ? res.items : []
          setRecent(next)
          setPreview(function (prev) {
            if (prev === null) return null
            const item = next.filter(function (r) { return r.dir === prev.dir })[0]
            if (!item) return null
            const files = Array.isArray(item.files) ? item.files : []
            const name = options && options.dir === prev.dir && options.renamed ? options.renamed : (prev.file && prev.file.name)
            return { dir: prev.dir, file: files.filter(function (f) { return f.name === name })[0] || files[0] || null }
          })
        }, function (e) {
          setRecentError(t('cantReadHistory') + '：' + String((e && e.message) || e))
          setRecent([])
        })
      }

      /**
       * 轮询下载进度。
       *
       * 每次拿到都写回 store，所以组件中途被卸载也不影响：重新挂载后
       * `useEffect` 会再起一次轮询，而 Host 那边任务一直在跑。
       */
      function pollOnce (jobId) {
        stopPolling()
        getJson(API_PROGRESS + (jobId === undefined || jobId === null ? '' : '?job=' + encodeURIComponent(String(jobId))))
          .then(function (res) {
            if (!res || res.ok !== true) {
              poller = setTimeout(function () { pollOnce(jobId) }, 1200)
              return
            }
            if (res.job === null || res.stale === true) {
              setJob(null)
              return
            }
            setJob(res)
            if (res.finished === true) {
              // 收尾：刷新已下载列表，把完成提示摆出来。
              setDone({ saved: (res.items || []).filter(function (r) { return r.status === 'done' }), dir: String(res.dir || '') })
              loadRecent()
              return
            }
            poller = setTimeout(function () { pollOnce(jobId) }, 500)
          }, function () {
            poller = setTimeout(function () { pollOnce(jobId) }, 1200)
          })
      }

      // 挂载时：拉一次已下载；如果 Host 上还有任务在跑，接着轮询。
      React.useEffect(function () {
        loadRecent()
        getJson(API_PROGRESS).then(function (res) {
          if (res && res.ok === true && res.job !== null && res.finished !== true) {
            setJob(res)
            pollOnce(res.job)
          } else if (res && res.ok === true && res.job !== null) {
            // 已经跑完但状态还在：把结果摆出来，别让它看起来像没下过。
            setJob(res)
            setDone({ saved: (res.items || []).filter(function (r) { return r.status === 'done' }), dir: String(res.dir || '') })
          }
        }, function () { /* 拿不到就当没有任务 */ })
        return function () { stopPolling() }
      }, [])

      function flashFor (text) {
        setFlash(text)
        setTimeout(function () { setFlash('') }, 2600)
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
       * 开始下载。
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
        setError('')
        setDone(null)
        getJson(API_SAVE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function (res) {
          if (!res || res.ok !== true) {
            setError(res && res.message ? String(res.message) : t('failed'))
            return
          }
          // Host 立刻回了「开始了」，真正的进度靠轮询。
          pollOnce(res.jobId)
        }, function (e) {
          setError(t('hostFailed') + String((e && e.message) || e))
        })
      }

      function apiFiles (body) {
        return getJson(API_FILES, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      }

      function doFileAction (action, item, file, extra) {
        const payload = Object.assign({ action: action, dir: item.dir, name: file === undefined ? '' : file.name }, extra || {})
        setBusyFiles(String(file ? file.name : item.dir))
        apiFiles(payload).then(function (res) {
          setBusyFiles('')
          if (!res || res.ok !== true) {
            setRecentError(res && res.message ? String(res.message) : t('cantOpen'))
            if (res && res.removed > 0) loadRecent({ keepError: true })
            return
          }
          setRecentError('')
          if (action === 'copy') flashFor(t('copiedFile'))
          if (action === 'rename') { flashFor(t('renamedFile')); setRenaming('') }
          if (action === 'delete-file') flashFor(t('deletedFile'))
          if (action === 'delete-dir') flashFor(t('deletedPost'))
          if (preview !== null && action === 'delete-dir') setPreview(null)
          loadRecent({ dir: item.dir, renamed: action === 'rename' ? res.name : '' })
        }, function (e) {
          setBusyFiles('')
          setRecentError(String((e && e.message) || e))
        })
      }

      // Native file clipboard preserves GIF animation and original video bytes.
      function copyToClipboard (item, file) {
        setBusyFiles(file.name)
        setRecentError('')
        apiFiles({ action: 'clipboard-file', dir: item.dir, name: file.name }).then(function (res) {
          setBusyFiles('')
          if (res && res.ok === true) flashFor(t('copiedReal'))
          else setRecentError(res && res.message ? String(res.message) : t('copyRealFailed'))
        }, function (e) {
          setBusyFiles('')
          setRecentError(t('copyRealFailed') + '：' + String((e && e.message) || e))
        })
      }

      React.useEffect(function () {
        if (asking === null || typeof document === 'undefined') return undefined
        const previous = document.activeElement
        const dialog = document.getElementById('dsxxg-delete-dialog')
        const cancel = document.getElementById('dsxxg-delete-cancel')
        if (cancel) cancel.focus()
        const onKey = function (event) {
          if (event.key === 'Escape') { event.preventDefault(); setAsking(null) }
          if (event.key === 'Tab' && dialog) {
            const buttons = dialog.querySelectorAll('button:not(:disabled)')
            const first = buttons[0]
            const last = buttons[buttons.length - 1]
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
          }
        }
        const keepFocus = function (event) {
          if (dialog && !dialog.contains(event.target) && cancel) cancel.focus()
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('focusin', keepFocus)
        return function () {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('focusin', keepFocus)
          if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus()
        }
      }, [asking])

      const active = job !== null && job.finished !== true
      const busy = loading || active

      // ── 下载区 ──────────────────────────────────────────────
      const selectedCount = items.filter(function (it) { return selected[it.id] === true }).length
      const allSelected = items.length > 0 && selectedCount === items.length

      function toggle (id) {
        if (active) return
        setSelected(function (prev) {
          const next = Object.assign({}, prev)
          next[id] = next[id] !== true
          return next
        })
      }

      function toggleAll () {
        if (active) return
        if (allSelected) { setSelected({}); return }
        const next = {}
        for (const it of items) next[it.id] = true
        setSelected(next)
      }

      // 进度按 index 索引，方便贴到格子上。
      const progressByIndex = {}
      if (job !== null && Array.isArray(job.items)) {
        for (const row of job.items) progressByIndex[row.index] = row
      }

      const cells = items.map(function (it) {
        const thumbFailed = failedThumbs[it.id] === true
        const on = selected[it.id] === true
        const row = progressByIndex[it.index]
        const kindLabel = it.kind === 'gif' ? 'GIF' : (it.kind === 'photo' ? t('kindPhoto') : t('kindVideo'))
        const cellClass = 'dsxxg-cell' + (on ? ' dsxxg-cell-on' : '') +
          (row !== undefined && row.status === 'running' ? ' dsxxg-cell-busy' : '') +
          (row !== undefined && row.status === 'done' ? ' dsxxg-cell-done' : '') +
          (row !== undefined && row.status === 'failed' ? ' dsxxg-cell-fail' : '')
        const cell = [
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
        ]
        // 下载中 / 完成 / 失败都在格子上直接说，不必去别处找。
        if (row !== undefined && row.status === 'running') {
          cell.push(el('div', { key: 'bar', className: 'dsxxg-cell-bar' }, [
            el('div', { key: 'f', className: 'dsxxg-cell-bar-fill', style: { width: String(percent(row.got, row.total)) + '%' } }),
          ]))
        }
        if (row !== undefined && row.status === 'done') {
          cell.push(el('span', { key: 'ok', className: 'dsxxg-cell-mark' }, ['✓']))
        }
        if (row !== undefined && row.status === 'failed') {
          cell.push(el('span', { key: 'x', className: 'dsxxg-cell-mark dsxxg-cell-mark-bad' }, ['!']))
        }
        return el('div', {
          key: it.id,
          className: cellClass,
          onClick: function () { toggle(it.id) },
          role: 'checkbox',
          'aria-checked': on,
          tabIndex: 0,
          title: it.url,
          onKeyDown: function (event) {
            if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); toggle(it.id) }
          },
        }, cell)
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
          }, [active ? t('saving') : (t('saveSel') + String(selectedCount) + t('unitCount'))]),
          el('button', {
            key: 'again',
            className: 'dsxxg-btn',
            disabled: loading,
            onClick: function () {
              stopPolling()
              setPost(null); setItems([]); setSelected({}); setDone(null)
              setInput(''); setNote(''); setVideoNote(''); setJob(null)
            },
          }, [t('again')]),
        ]))

        // 总进度条：一眼看出这批还剩多少。
        if (job !== null) {
          const fin = job.done + job.failed
          const pct = percent(fin, job.total)
          getPane.push(el('div', { key: 'prog', className: 'dsxxg-prog' }, [
            el('div', { key: 't', className: 'dsxxg-prog-head' }, [
              el('span', { key: 'l' }, [
                job.finished === true
                  ? t('progDone')
                  : (t('progRunning') + String(fin) + '/' + String(job.total)),
              ]),
              el('span', { key: 'r', className: 'dsxxg-prog-pct' }, [String(pct) + '%']),
            ]),
            el('div', { key: 'bar', className: 'dsxxg-bar' }, [
              el('div', { key: 'f', className: 'dsxxg-bar-fill', style: { width: String(pct) + '%' } }),
            ]),
            job.message !== '' ? el('div', { key: 'm', className: 'dsxxg-note dsxxg-muted' }, [String(job.message)]) : null,
          ]))
        }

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
        // 空状态：给一块引导，而不是一片空白加一行小字。
        getPane.push(el('div', { key: 'lead', className: 'dsxxg-lead' }, [
          el('div', { key: 'i', className: 'dsxxg-lead-icon' }, ['↓']),
          el('div', { key: 't', className: 'dsxxg-lead-title' }, [t('leadTitle')]),
          el('div', { key: 's', className: 'dsxxg-lead-sub' }, [t('leadSub')]),
        ]))
      }

      if (note !== '' && error === '') {
        getPane.push(el('div', { key: 'note', className: 'dsxxg-note dsxxg-muted' }, [note]))
      }
      if (done !== null && done.saved.length > 0) {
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
        getPane.push(el('div', { key: 'err', className: 'dsxxg-note dsxxg-err', role: 'alert' }, [error]))
      }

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

      // ── 已下载区 ────────────────────────────────────────────
      //
      // Full-width collections; focused preview is a destination, not a second sidebar.
      const listPane = []
      if (recentError !== '') {
        listPane.push(el('div', { key: 'e', className: 'dsxxg-note dsxxg-err', role: 'alert' }, [recentError]))
      }
      if (flash !== '') {
        listPane.push(el('div', { key: 'f', className: 'dsxxg-flash', role: 'status', 'aria-live': 'polite' }, [flash]))
      }

      if (recent === null) {
        listPane.push(el('div', { key: 'l', className: 'dsxxg-note dsxxg-muted' }, [t('readingHistory')]))
      } else if (recent.length === 0) {
        listPane.push(el('div', { key: 'empty', className: 'dsxxg-empty' }, [
          el('div', { key: 't', className: 'dsxxg-empty-t' }, [t('emptyList')]),
          el('div', { key: 's' }, [t('emptyListSub')]),
        ]))
      } else {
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
            el('h2', { key: 'h', className: 'dsxxg-grp-h' }, [t(spec.key)]),
            el('div', { key: 'c', className: 'dsxxg-card' }, rows.map(function (item) {
              const on = preview !== null && preview.dir === item.dir
              const files = Array.isArray(item.files) ? item.files : []
              const cover = files.filter(function (f) { return !isVideoName(f.name) })[0] || files[0]
              const author = cover && String(cover.name).match(/^([A-Za-z0-9_-]+)_\d+_\d+x\d+/)
              return el('button', {
                key: item.dir,
                ref: function (node) {
                  if (node) galleryNodes.current.set(item.dir, node)
                  else galleryNodes.current.delete(item.dir)
                },
                className: 'dsxxg-item' + (on ? ' dsxxg-item-on' : ''),
                title: t('post') + String(item.postId),
                'aria-label': t('post') + String(item.postId) + ' · ' + String(item.count) + t('gifCount'),
                onClick: function () {
                  galleryOpener.current = item.dir
                  setRenaming('')
                  setPreview({ dir: item.dir, name: cover ? cover.name : '', file: cover || null })
                },
              }, [
                el('span', { key: 'cv', className: 'dsxxg-item-cover' }, [
                  cover === undefined
                    ? el('span', { className: 'dsxxg-item-play' }, [t('noPreview')])
                  : (isVideoName(cover.name)
                      ? (videoFallback[videoKey(item.dir, cover.name)] === true
                          ? el('span', { key: 'v', className: 'dsxxg-item-play' }, ['▶', t('kindVideo')])
                          : el(VideoFrame, {
                            key: 'v',
                            src: fileUrl(item.dir, cover.name),
                            onLoaded: function () {
                              setVideoFallback(function (prev) {
                                if (prev[videoKey(item.dir, cover.name)] !== true) return prev
                                const next = Object.assign({}, prev)
                                delete next[videoKey(item.dir, cover.name)]
                                return next
                              })
                            },
                            onError: function () { coverError(item.dir, cover.name) },
                          }))
                      : el('img', { key: 'i', src: fileUrl(item.dir, cover.name), alt: '', loading: 'lazy', decoding: 'async' })),
                  el('span', { className: 'dsxxg-item-count' }, [String(item.count) + t('gifCount')]),
                  cover !== undefined && isVideoName(cover.name)
                    ? el('span', { key: 'kind', className: 'dsxxg-item-badge' }, ['▶ ', t('kindVideo')])
                    : null,
                ]),
                el('span', { key: 'tx', className: 'dsxxg-item-text' }, [
                  el('span', { key: 't', className: 'dsxxg-item-id' }, [author ? '@' + author[1] : t('collection')]),
                  el('span', { key: 's', className: 'dsxxg-item-sub' }, [
                    el('span', { key: 'w', className: 'dsxxg-item-time' }, [whenText(item.at)]),
                    el('span', { key: 'd2', className: 'dsxxg-dot' }, ['·']),
                    el('span', { key: 'z' }, [sizeText(item.bytes)]),
                  ]),
                ]),
              ])
            })),
          ]))
        }
        listPane.push(el('div', { key: 'gallery', ref: galleryContainer, tabIndex: -1, 'aria-label': t('tabOwn'), className: 'dsxxg-gallery', hidden: preview !== null }, blocks))
        if (preview !== null) listPane.push(el('div', {
          key: 'detail', className: 'dsxxg-detail',
          onKeyDown: function (event) {
            if (event.key === 'Escape' && asking === null && renaming === '' && !/^(INPUT|TEXTAREA|VIDEO)$/.test(event.target.tagName) && !(event.target.closest && event.target.closest('details[open]'))) {
              event.preventDefault()
              closePreview()
            }
          },
        }, [renderDetail()]))
      }

      /**
        * Focused collection destination.
       *
       * 预览用 box 固定上限，图片和视频都缩进容器里，绝不按原始尺寸铺开。
       */
      function renderDetail () {
        if (preview === null) {
          return el('div', { key: 'none', className: 'dsxxg-empty' }, [
            el('div', { key: 't', className: 'dsxxg-empty-t' }, [t('pickPost')]),
          ])
        }
        const item = (recent || []).filter(function (r) { return r.dir === preview.dir })[0]
        if (item === undefined) return null
        const files = Array.isArray(item.files) ? item.files : []
        const current = files.filter(function (f) { return preview.file && f.name === preview.file.name })[0] || files[0] || null
        const isOpen = opening === item.dir

        return el('div', { key: 'd', className: 'dsxxg-detail-inner' }, [
          el('button', { key: 'back', id: 'dsxxg-back', ref: backButton, className: 'dsxxg-btn dsxxg-btn-q dsxxg-back', onClick: closePreview }, ['‹ ', t('backGallery')]),
          el('div', { key: 'head', className: 'dsxxg-detail-head' }, [
            el('div', { key: 'l', className: 'dsxxg-detail-title' }, [
              el('div', { key: 't', className: 'dsxxg-detail-id' }, [t('post') + String(item.postId)]),
              el('div', { key: 's', className: 'dsxxg-detail-sub' }, [
                String(item.count) + t('gifCount'),
                el('span', { key: 'd1', className: 'dsxxg-dot' }, ['·']),
                sizeText(item.bytes),
                el('span', { key: 'd2', className: 'dsxxg-dot' }, ['·']),
                whenText(item.at),
              ]),
            ]),
            el('div', { key: 'r', className: 'dsxxg-detail-tools' }, [
              el('button', {
                key: 'open',
                className: 'dsxxg-btn dsxxg-btn-q',
                disabled: isOpen,
                onClick: function () { openDir(item) },
              }, [isOpen ? t('opening') : t('reveal')]),

            ]),
          ]),

          // Bounded contain stage takes the remaining panel space.
          el('div', { key: 'stage', className: 'dsxxg-stage' }, [
            current === null
              ? el('div', { key: 'none', className: 'dsxxg-muted' }, [t('noPreview')])
              : (isVideoName(current.name)
                  ? el('video', {
                    key: 'v',
                    className: 'dsxxg-stage-media',
                    src: fileUrl(item.dir, current.name),
                    controls: true,
                    preload: 'metadata',
                  })
                  : el('img', {
                    key: 'i',
                    className: 'dsxxg-stage-media',
                    src: fileUrl(item.dir, current.name),
                    alt: current.name,
                  })),
          ]),

          // 文件名 + 动作
          el('div', { key: 'bar', className: 'dsxxg-detail-bar' }, [
            renaming === currentKey(item.dir, current)
              ? el('input', {
                key: 'in',
                className: 'dsxxg-input dsxxg-input-sm',
                value: renameText,
                autoFocus: true,
                onChange: function (e) { setRenameText(e.target.value) },
                onKeyDown: function (e) {
                  if (e.key === 'Enter') doFileAction('rename', item, current, { to: renameText })
                  if (e.key === 'Escape') setRenaming('')
                },
              })
              : el('span', { key: 'n', className: 'dsxxg-detail-file' }, [String(current === null ? '' : current.name)]),
            current === null ? null : el('span', { key: 's', className: 'dsxxg-row-n' }, [sizeText(current.size)]),
          ]),

          el('div', { key: 'acts', className: 'dsxxg-detail-actions' }, [
            el('button', {
              key: 'copy',
              className: 'dsxxg-btn dsxxg-btn-p',
              disabled: current === null || busyFiles === (current && current.name),
              onClick: function () { copyToClipboard(item, current) },
            }, [t('copyClip')]),
            el('details', {
              key: 'more', className: 'dsxxg-more',
              onKeyDown: function (event) {
                if (event.key === 'Escape' && event.currentTarget.open) {
                  event.preventDefault()
                  event.stopPropagation()
                  event.currentTarget.open = false
                  const summary = event.currentTarget.querySelector('summary')
                  if (summary) summary.focus()
                }
              },
            }, [
              el('summary', { className: 'dsxxg-btn', 'aria-label': t('more') }, [t('more'), ' ···']),
              el('div', {
                className: 'dsxxg-more-actions',
                onClick: function (event) {
                  if (!event.target.closest('button')) return
                  const details = event.target.closest('details')
                  if (details) {
                    details.open = false
                    const summary = details.querySelector('summary')
                    if (summary) summary.focus()
                  }
                },
              }, [
            el('button', {
              key: 'rn',
              className: 'dsxxg-btn',
              disabled: current === null,
              onClick: function () {
                setRenaming(currentKey(item.dir, current))
                setRenameText(String(current === null ? '' : current.name))
              },
            }, [t('rename')]),
            el('button', {
              key: 'cp',
              className: 'dsxxg-btn',
              disabled: current === null || busyFiles === (current && current.name),
              onClick: function () { doFileAction('copy', item, current) },
            }, [t('copyFile')]),
            el('button', {
              key: 'dl',
              className: 'dsxxg-btn',
              disabled: current === null,
              onClick: function () {
                if (current === null) return
                const a = document.createElement('a')
                a.href = fileUrl(item.dir, current.name)
                a.download = current.name
                a.click()
              },
            }, [t('saveToDisk')]),
            el('button', {
              key: 'rm',
              className: 'dsxxg-btn dsxxg-btn-danger',
              disabled: current === null || busyFiles === (current && current.name),
              onClick: function () { setAsking({ kind: 'delete-file', item: item, file: current }) },
            }, [t('deleteFile')]),
              el('button', {
                key: 'del',
                className: 'dsxxg-btn dsxxg-btn-q dsxxg-btn-danger',
                disabled: busyFiles === item.dir,
                onClick: function () { setAsking({ kind: 'delete-dir', item: item, file: null }) },
              }, [t('deletePost')]),
              ]),
            ]),
          ]),

          // 这一条贴子里的全部文件，点一个换预览
          el('div', { key: 'grid', className: 'dsxxg-files' }, files.map(function (f) {
            const on = current !== null && current.name === f.name
            return el('button', {
              key: f.name,
              className: 'dsxxg-tile' + (on ? ' dsxxg-tile-on' : ''),
              title: f.name + ' · ' + sizeText(f.size),
              'aria-label': f.name,
              'aria-pressed': on,
              onClick: function () {
                setRenaming('')
                setPreview({ dir: item.dir, name: f.name, file: f })
              },
            }, [
              isVideoName(f.name)
                ? (videoFallback[videoKey(item.dir, f.name)] === true
                    ? el('span', { key: 'v', className: 'dsxxg-tile-play' }, ['▶'])
                    : el(VideoFrame, {
                      src: fileUrl(item.dir, f.name),
                      onLoaded: function () {
                        setVideoFallback(function (prev) {
                          if (prev[videoKey(item.dir, f.name)] !== true) return prev
                          const next = Object.assign({}, prev)
                          delete next[videoKey(item.dir, f.name)]
                          return next
                        })
                      },
                      onError: function () { coverError(item.dir, f.name) },
                    }))
                : el('img', { key: 'i', src: fileUrl(item.dir, f.name), alt: '', loading: 'lazy', decoding: 'async' }),
              el('span', { key: 'k', className: 'dsxxg-tile-kind' }, [
                f.kind === 'gif' ? 'GIF' : (f.kind === 'photo' ? t('kindPhoto') : t('kindVideo')),
              ]),
            ])
          })),
        ])
      }

      return el('div', { className: 'dsxxg-root' }, [
        el('div', { key: 'wrap', className: 'dsxxg-wrap', inert: asking !== null }, [
          el('div', { key: 'head', className: 'dsxxg-head' }, [
            el('div', { key: 't', className: 'dsxxg-title' }, [t('title')]),
          ]),
          el('div', { key: 'seg', className: 'dsxxg-seg', role: 'tablist', 'aria-label': t('title') }, [
            el('button', {
              key: 'get',
              className: 'dsxxg-seg-i',
              role: 'tab',
              'aria-selected': tab === 'get',
              onKeyDown: function (e) { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.currentTarget.parentElement.querySelectorAll('button')[1].click(); e.currentTarget.parentElement.querySelectorAll('button')[1].focus() } },
              onClick: function () { setTab('get') },
            }, [t('tabGet') + (active ? ' ●' : '')]),
            el('button', {
              key: 'own',
              className: 'dsxxg-seg-i',
              role: 'tab',
              'aria-selected': tab === 'own',
              onKeyDown: function (e) { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.currentTarget.parentElement.querySelectorAll('button')[0].click(); e.currentTarget.parentElement.querySelectorAll('button')[0].focus() } },
              onClick: function () {
                setTab('own')
                loadRecent()
              },
            }, [t('tabOwn') + (recent !== null && recent.length > 0 ? '（' + String(recent.length) + '）' : '')]),
          ]),
          tab === 'get'
            ? el('div', { key: 'pane-get', className: 'dsxxg-pane' + (post === null && !busy ? ' dsxxg-pane-get-empty' : '') }, getPane)
            : el('div', { key: 'pane-own', className: 'dsxxg-pane dsxxg-pane-own' }, listPane),
        ]),
        asking !== null ? el('div', { key: 'confirm', className: 'dsxxg-modal-backdrop' }, [
          el('div', {
            id: 'dsxxg-delete-dialog', className: 'dsxxg-modal', role: 'alertdialog',
            'aria-modal': true, 'aria-labelledby': 'dsxxg-delete-title', 'aria-describedby': 'dsxxg-delete-description',
          }, [
            el('h2', { id: 'dsxxg-delete-title' }, [t(asking.kind === 'delete-file' ? 'confirmFile' : 'confirmPost')]),
            el('div', { className: 'dsxxg-delete-target' }, [asking.file ? asking.file.name : t('post') + asking.item.postId]),
            el('p', { id: 'dsxxg-delete-description' }, [
              asking.file ? '' : String(asking.item.count) + t('filesCount') + ' · ', t('deleteWarning'),
            ]),
            el('div', { className: 'dsxxg-modal-actions' }, [
              el('button', { id: 'dsxxg-delete-cancel', className: 'dsxxg-btn', onClick: function () { setAsking(null) } }, [t('cancel')]),
              el('button', { className: 'dsxxg-btn dsxxg-btn-danger', 'data-confirm-delete': true,
                onClick: function () {
                  const target = asking
                  setAsking(null)
                  doFileAction(target.kind, target.item, target.file || undefined)
                },
              }, [t('confirmDelete')]),
            ]),
          ]),
        ]) : null,
      ])
    }

    /** 改名输入框用它判断「正在改的是哪个文件」。 */
    function currentKey (dir, file) {
      return file === null || file === undefined ? '' : String(dir) + '/' + String(file.name)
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
