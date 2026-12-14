import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileToPasteboard } from '../clipboard.mjs'

test('GIF and MP4 paths are passed as argv, never injected into AppleScript', async () => {
  for (const path of ['/library/animated.gif', '/library/clip.mp4', '/library/a"\\\n恶意.gif']) {
    let call
    await copyFileToPasteboard(path, { platform: 'darwin', run: (cmd, args, opts, cb) => {
      call = { cmd, args, opts }; cb(null, '', '')
    } })
    assert.equal(call.cmd, '/usr/bin/osascript')
    assert.equal(call.args.at(-1), path)
    assert.match(call.args[1], /POSIX file \(item 1 of argv\)/)
    assert.doesNotMatch(call.args[1], /PNGf|read \(|animated\.gif|clip\.mp4/)
    assert.equal(call.opts.timeout, 8000)
    assert.notEqual(call.opts.shell, true)
  }
})

test('unsupported systems never invoke the clipboard process', async () => {
  let called = false
  await assert.rejects(copyFileToPasteboard('/library/clip.mp4', {
    platform: 'linux', run: () => { called = true },
  }), /macOS/)
  assert.equal(called, false)
})

test('native errors reject; never claim success or substitute path text', async () => {
  await assert.rejects(copyFileToPasteboard('/library/clip.mp4', {
    platform: 'darwin', run: (_cmd, _args, _opts, cb) => cb(new Error('timed out'), '', 'pasteboard unavailable'),
  }), /pasteboard unavailable/)
})

test('invalid file paths do not invoke osascript', async () => {
  for (const path of ['', 'relative.mp4', '/library/a\0.gif']) {
    await assert.rejects(copyFileToPasteboard(path, { platform: 'darwin', run: () => assert.fail('must not run') }))
  }
})

test('runtime package includes imported download worker and clipboard helper', async () => {
  const { readFile } = await import('node:fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.files.includes('job.mjs'))
  assert.ok(pkg.files.includes('clipboard.mjs'))
})

// These tests stub only the process boundary: they never overwrite the real clipboard.
// They prove command construction/error semantics, not paste support in destination apps.
