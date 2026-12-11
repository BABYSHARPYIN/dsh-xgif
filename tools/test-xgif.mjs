/**
 * 自检：解析、取列表、真下载、重名不覆盖。
 *
 * 直接跑 `node tools/test-xgif.mjs`。会真的往临时目录写几张 GIF（约 6 MB），
 * 跑完自己删；不碰 ~/Downloads，也不需要浏览器。
 */
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parsePostUrl, findPostUrl, listMedia, listGifs, fetchMedia, fetchGifBytes,
  fileNameFor, resolveProxy, mediaAvailability, MAX_BYTES, KIND_INFO,
} from '../xgif.mjs'

const TEST_POST = 'https://x.com/liamAlpha_cn/status/2130580636994064442'
let pass = 0
let fail = 0

function check (name, ok, detail) {
  if (ok) { pass += 1; console.log('  ✓ ' + name) } else { fail += 1; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')) }
}

console.log('\n[1] 地址解析')
{
  const cases = [
    ['https://x.com/a/status/123', { user: 'a', id: '123', label: '' }],
    ['https://x.com/a/status/123/video/2', { user: 'a', id: '123', label: '2' }],
    ['https://twitter.com/a/status/123?s=20', { user: 'a', id: '123', label: '' }],
    ['x.com/a/status/123', { user: 'a', id: '123', label: '' }],
    ['https://fxtwitter.com/a/status/123/', { user: 'a', id: '123', label: '' }],
    ['看这个 https://x.com/a/status/123 好笑', { user: 'a', id: '123', label: '' }],
  ]
  for (const [input, want] of cases) {
    const got = findPostUrl(input)
    check(input.slice(0, 46), JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got))
  }
  check('非贴子地址返回 null', findPostUrl('https://x.com/someone') === null)
  check('空串返回 null', phraseOrNull('') && findPostUrl('') === null)
  check('/video/0 也当编号 0', JSON.stringify(parsePostUrl('https://x.com/a/status/1/video/0')) === JSON.stringify({ user: 'a', id: '1', label: '0' }))
}

function phraseOrNull (s) { return s === '' }

console.log('\n[2] 文件名')
{
  const post = { user: 'liamAlpha_cn' }
  check('作者_序号_尺寸.gif', fileNameFor(post, { index: 1, width: 330, height: 330 }) === 'liamAlpha_cn_01_330x330.gif')
  check('两位数序号补零', fileNameFor(post, { index: 12, width: 0, height: 0 }) === 'liamAlpha_cn_12_gif.gif')
  check('作者名里的怪字符被剔掉', fileNameFor({ user: 'a/b..c' }, { index: 1, width: 1, height: 1 }) === 'abc_01_1x1.gif')
}

console.log('\n[3] 取贴子列表（真联网）')
const listed = await listGifs(findPostUrl(TEST_POST))
check('取到了', listed.ok === true, listed.message)
if (listed.ok !== true) {
  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败（联网部分没跑）')
  process.exit(fail === 0 ? 0 : 1)
}
check('作者是 liamAlpha_cn', listed.post.user === 'liamAlpha_cn', listed.post.user)
check('至少有 5 项', listed.items.length >= 5, String(listed.items.length))
check('gif 项都指向 gif.fxtwitter.com',
  listed.items.filter((g) => g.kind === 'gif').every((g) => g.url.startsWith('https://gif.fxtwitter.com/tweet_video/')))
check('编号从 1 连续', listed.items.every((g, i) => g.index === i + 1))
check('每项都有尺寸', listed.items.every((g) => g.width > 0 && g.height > 0))
check('每项都标了类型', listed.items.every((g) => ['gif','photo','video'].includes(g.kind)))

console.log('\n[3b] 媒体类型与文件名')
{
  const kinds = new Set(listed.items.map((it) => it.kind))
  check('返回的每一项都有 kind', kinds.size > 0 && [...kinds].every((k) => ['gif', 'photo', 'video'].includes(k)), [...kinds].join(','))
  check('gif 项扩展名是 gif', listed.items.filter((it) => it.kind === 'gif').every((it) => it.ext === 'gif'))
  const p = { user: 'someone' }
  check('gif 文件名以 .gif 结尾', fileNameFor(p, { index: 1, kind: 'gif', ext: 'gif', width: 10, height: 10 }).endsWith('.gif'))
  check('图片文件名以 .jpg 结尾', fileNameFor(p, { index: 2, kind: 'photo', ext: 'jpg', width: 10, height: 10 }).endsWith('.jpg'))
  check('视频文件名以 .mp4 结尾', fileNameFor(p, { index: 3, kind: 'video', ext: 'mp4', width: 10, height: 10 }).endsWith('.mp4'))
  check('图片的序号带前导零', fileNameFor(p, { index: 2, kind: 'photo', ext: 'jpg', width: 10, height: 10 }) === 'someone_02_10x10.jpg')
}

console.log('\n[3c] 代理探测')
{
  const proxy = await resolveProxy()
  const hasProxy = proxy !== '' && proxy !== null && typeof proxy === 'object' && typeof proxy.host === 'string'
  console.log('      探测结果：' + (hasProxy ? proxy.host + ':' + String(proxy.port) : '（无代理）'))
  check('返回的是解析好的结果而不是 Promise', hasProxy || proxy === '', String(proxy))
  const video = await mediaAvailability('video')
  check('gif 不需要代理', (await mediaAvailability('gif')).ok === true)
  check('图片不需要代理', (await mediaAvailability('photo')).ok === true)
  if (hasProxy) check('有代理时视频可用', video.ok === true, JSON.stringify(video))
  else check('无代理时视频明确说不行', video.ok === false && String(video.why).includes('代理'), JSON.stringify(video))
}

console.log('\n[4] 域名白名单')
{
  const bad = await fetchGifBytes('https://example.com/tweet_video/abc.gif')
  check('拒绝别的域名', bad.ok === false && bad.why === 'host-not-allowed', bad.why)
  const bad2 = await fetchGifBytes('https://gif.fxtwitter.com/etc/passwd')
  check('拒绝奇怪路径', bad2.ok === false && bad2.why === 'bad-path', bad2.why)
}

console.log('\n[5] 真下载 + 重名不覆盖')
{
  const dir = await mkdtemp(join(tmpdir(), 'xgif-test-'))
  try {
    const first = listed.items[0]
    const bytes = await fetchGifBytes(first.url)
    check('下到字节', bytes.ok === true, bytes.why)
    if (bytes.ok === true) {
      check('是 GIF89a', bytes.buffer.slice(0, 6).toString('latin1').startsWith('GIF8'))
      check('大小合理（>10 KB）', bytes.buffer.length > 10 * 1024, String(bytes.buffer.length))
      const name = fileNameFor(listed.post, first)
      await writeFile(join(dir, name), bytes.buffer)
      const again = await readdir(dir)
      check('文件名符合规则', again.includes(name), again.join(','))
      const st = await stat(join(dir, name))
      check('盘上字节数一致', st.size === bytes.buffer.length)
      const onDisk = await readFile(join(dir, name))
      check('盘上内容一致', onDisk.equals(bytes.buffer))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

console.log('\n[6] 视频真下载（需代理）')
{
  const proxy = await resolveProxy()
  if (proxy === '' || proxy === null) {
    check('无代理，跳过视频下载（不算失败）', true)
  } else {
    // 用这条贴子里第一个 gif 的 mp4 源当视频样本：它确实在 video.twimg.com 上，
    // 走的就是视频那条代理通道。
    const gif = listed.items.find((it) => it.kind === 'gif')
    const mp4 = gif === undefined ? '' : String(gif.source || '')
    if (!/^https:\/\/video\.twimg\.com\//.test(mp4)) {
      check('拿不到视频样本，跳过（不算失败）', true)
    } else {
      const got = await fetchMedia({ kind: 'video', url: mp4, ext: 'mp4' })
      check('经代理下到视频', got.ok === true, String(got.why || ''))
      if (got.ok === true) {
        check('是 MP4（带 ftyp）', got.buffer.slice(4, 8).toString('latin1') === 'ftyp', got.buffer.slice(0, 12).toString('latin1'))
        check('大小合理（>10 KB）', got.buffer.length > 10 * 1024, String(got.buffer.length))
      }
    }
  }
}

console.log('\n[7] 图片路径')
{
  // 图片线上要用 wsrv 代理，这里验白名单与魔数校验能挡住冒充的东西。
  const bad = await fetchMedia({ kind: 'photo', url: 'https://example.com/a.jpg' })
  check('图片拒绝别的域名', bad.ok === false && bad.why === 'host-not-allowed', bad.why)
  const badVideo = await fetchMedia({ kind: 'video', url: 'https://pbs.twimg.com/a.mp4' })
  check('视频拒绝非 video 主机', badVideo.ok === false && badVideo.why === 'host-not-allowed', badVideo.why)
  const notVideo = await fetchMedia({ kind: 'video', url: 'https://video.twimg.com/a.txt' })
  check('视频拒绝非 mp4 路径', notVideo.ok === false && notVideo.why === 'bad-path', notVideo.why)
  const unknown = await fetchMedia({ kind: 'audio', url: 'https://video.twimg.com/a.mp4' })
  check('未知类型直接拒绝', unknown.ok === false && unknown.why === 'unknown-kind', unknown.why)
}

console.log('\n[8] 断点续传')
{
  const { downloadToFile } = await import('../xgif.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'xgif-resume-'))
  try {
    const gif = listed.items.find((it) => it.kind === 'gif')
    const target = join(dir, 'out.gif')
    const part = target + '.part'

    // 先拿一份完整的，作为"正确答案"
    const whole = await downloadToFile(gif, target, {})
    check('第一次下载成功', whole.ok === true, String(whole.why || ''))
    const reference = await readFile(target)

    // 砍掉一半，造出"下到一半断了"
    await rm(target)
    await writeFile(part, reference.slice(0, Math.floor(reference.length / 2)))
    const half = (await stat(part)).size
    check('造出一个半截 .part', half > 0 && half < reference.length, String(half) + '/' + String(reference.length))

    let ticks = 0
    const resumed = await downloadToFile(gif, target, { onProgress: () => { ticks += 1 } })
    check('续传成功', resumed.ok === true, String(resumed.why || ''))
    check('标记为续传', resumed.resumed === true)
    check('字节数与完整文件一致', resumed.bytes === reference.length, String(resumed.bytes))
    const got = await readFile(target)
    check('内容与完整文件逐字节一致', got.equals(reference))
    check('续传过程中有进度回调', ticks > 0, String(ticks))
    check('.part 已清理', await stat(part).then(() => false).catch(() => true))

    // 已经下完的不重复下：同名目标存在时应拒绝，让调用方换名
    const again = await downloadToFile(gif, target, {})
    check('目标已存在时不覆盖', again.ok === false && again.why === 'exists', String(again.why))

    // 半截文件是垃圾时应被识别并丢掉，而不是拼成一个坏 GIF
    const badTarget = join(dir, 'bad.gif')
    const badPart = badTarget + '.part'
    await writeFile(badPart, Buffer.from('not a gif at all, really'))
    const bad = await downloadToFile(gif, badTarget, {})
    // 续传会从这堆垃圾后面接着下，拼出来的魔数不对 → 校验失败
    check('坏掉续传会被魔数校验拦下', bad.ok === false, String(bad.ok))
    check('坏文件没留下', await stat(badTarget).then(() => false).catch(() => true))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

console.log('\n结果：' + String(pass) + ' 通过，' + String(fail) + ' 失败')
process.exit(fail === 0 ? 0 : 1)

// 放最后，避免上面用 import 的名字和它撞车。
async function writeFile (path, data) {
  const { writeFile: w } = await import('node:fs/promises')
  return w(path, data)
}
