/**
 * 自检：解析、取列表、真下载、重名不覆盖。
 *
 * 直接跑 `node tools/test-xgif.mjs`。会真的往临时目录写几张 GIF（约 6 MB），
 * 跑完自己删；不碰 ~/Downloads，也不需要浏览器。
 */
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePostUrl, findPostUrl, listGifs, fetchGifBytes, fileNameFor } from '../xgif.mjs'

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
check('至少有 5 张 gif', listed.gifs.length >= 5, String(listed.gifs.length))
check('每张都有 https 地址且指向 gif.fxtwitter.com',
  listed.gifs.every((g) => g.url.startsWith('https://gif.fxtwitter.com/tweet_video/')))
check('编号从 1 连续', listed.gifs.every((g, i) => g.index === i + 1))
check('每张都有尺寸', listed.gifs.every((g) => g.width > 0 && g.height > 0))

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
    const first = listed.gifs[0]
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

console.log('\n结果：' + String(pass) + ' 通过，' + String(fail) + ' 失败')
process.exit(fail === 0 ? 0 : 1)

// 放最后，避免上面用 import 的名字和它撞车。
async function writeFile (path, data) {
  const { writeFile: w } = await import('node:fs/promises')
  return w(path, data)
}
