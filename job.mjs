/**
 * 并发下载器 —— Host 与工具共用。
 *
 * 为什么要并发：一条贴子十几张图、几个视频是常事，串行时等待时间基本等于
 * 各文件耗时之和。GIF 一张 1~2 MB，视频更大，网络往返占了大头，同时开几个
 * 连接能把这段时间叠起来。默认 4 路：再高对 twimg 不礼貌，也容易触发限速。
 *
 * 每个文件的失败都只影响它自己：某一项超时不该把整批带停。
 */
import { mkdir } from 'node:fs/promises'
import { downloadToFile, fileNameFor, uniquePathFor } from './xgif.mjs'

/** 默认并发数。可用 XGIF_CONCURRENCY 调整，上限 8 —— 再多对源站不友好。 */
export function concurrencyLimit () {
  const raw = Number(process.env.XGIF_CONCURRENCY)
  if (Number.isFinite(raw) && raw >= 1) return Math.min(Math.floor(raw), 8)
  return 4
}

/**
 * 跑一批下载。
 *
 * `progress` 是调用方给的进度对象，这里**原地**更新它（`items[i].status` 等），
 * 这样轮询路由随时读到的都是最新的，不必额外维护一份事件流。
 *
 * 返回 `{ saved, failed }` 的最终汇总；进度对象里也有同样内容。
 */
export async function runDownloadJob (spec, progress) {
  const items = Array.isArray(spec.items) ? spec.items : []
  const dir = String(spec.dir || '')
  const post = spec.post || {}
  const limit = Math.max(1, Math.min(Number(spec.concurrency) || concurrencyLimit(), 8))

  if (dir === '') {
    // 没有目录就没法写盘：把它当成整批失败，别让调用方以为成功了。
    for (const it of progress.items) {
      it.status = 'failed'
      it.message = '没有目标目录'
    }
    progress.finished = true
    progress.message = '没有目标目录'
    return { saved: [], failed: progress.items.map((it) => ({ index: it.index, message: '没有目标目录' })) }
  }

  try {
    await mkdir(dir, { recursive: true })
  } catch (e) {
    for (const it of progress.items) {
      it.status = 'failed'
      it.message = '建不了目录'
    }
    progress.finished = true
    progress.message = '建不了目录：' + String((e && e.message) || e)
    return { saved: [], failed: progress.items.map((it) => ({ index: it.index, message: '建不了目录' })) }
  }

  const saved = []
  const failed = []
  let next = 0

  /**
   * 一个 worker：不停地从共享游标取下一项。
   *
   * 取号是同步的（JS 单线程），所以不需要锁；谁先拿到谁就做。
   */
  async function worker () {
    for (;;) {
      const at = next
      next += 1
      if (at >= items.length) return
      const item = items[at]
      const row = progress.items[at]
      row.status = 'running'
      progress.running += 1

      // 每个文件一个独立的进度格：面板据此显示这一项下了多少。
      row.total = 0
      row.got = 0

      let target = ''
      try {
        target = await uniquePathFor(dir, fileNameFor(post, item))
      } catch (e) {
        row.status = 'failed'
        row.message = '取不到可用文件名'
        failed.push({ index: item.index, kind: item.kind, message: '取不到可用文件名' })
        progress.failed += 1
        progress.running -= 1
        continue
      }

      // downloadToFile 断点续传：`.part` 里已有的字节会被接着写。
      const got = await downloadToFile(item, target, {
        onProgress: (bytes, total) => {
          row.got = bytes
          row.total = total
          progress.bytesDone = sumBytes(progress)
        },
      })

      progress.running -= 1
      if (got.ok !== true) {
        row.status = 'failed'
        row.message = got.why === 'incomplete' ? '没下完，可重试续传' : String(got.why)
        failed.push({ index: item.index, kind: item.kind, message: String(got.why) })
        progress.failed += 1
        continue
      }

      row.status = 'done'
      row.bytes = got.bytes
      row.got = got.bytes
      row.path = target
      row.resumed = got.resumed === true
      saved.push({
        index: item.index,
        kind: item.kind,
        path: target,
        bytes: got.bytes,
        width: item.width,
        height: item.height,
        resumed: got.resumed === true,
      })
      progress.done += 1
      progress.bytesDone = sumBytes(progress)
    }
  }

  const workers = []
  for (let n = 0; n < Math.min(limit, items.length); n += 1) workers.push(worker())
  await Promise.all(workers)

  progress.finished = true
  progress.finishedAt = Date.now()
  if (saved.length > 0 && failed.length > 0) {
    progress.message = '存下 ' + String(saved.length) + ' 个，' + String(failed.length) + ' 个失败'
  } else if (saved.length === 0) {
    progress.message = '一个都没存下来'
  } else {
    progress.message = ''
  }
  return { saved, failed }
}

/** 已完成的字节总数，面板拿去画总进度。 */
function sumBytes (progress) {
  let n = 0
  for (const row of progress.items) {
    if (row.status === 'done') n += row.bytes || 0
  }
  return n
}

/**
 * 给一批媒体项建一个进度对象。
 *
 * 每一项先标 `pending`，面板据此在下载开始前就把格子画全。
 */
export function newProgress (items) {
  return {
    items: items.map((it) => ({
      index: it.index,
      kind: it.kind,
      id: it.id,
      width: it.width,
      height: it.height,
      status: 'pending',
      bytes: 0,
      got: 0,
      total: 0,
      resumed: false,
      path: '',
      message: '',
    })),
    total: items.length,
    bytesDone: 0,
    done: 0,
    failed: 0,
    running: 0,
    finished: false,
    startedAt: Date.now(),
    finishedAt: 0,
    message: '',
  }
}
