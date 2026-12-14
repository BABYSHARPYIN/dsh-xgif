import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

const fixture = await mkdtemp(join(tmpdir(), 'xgif-file-safety-'))
process.env.XGIF_DOWNLOAD_DIR = fixture
const root = join(fixture, 'x-gifs')
await mkdir(root)
const routes = new Map()
const disposers = []
const { apply } = await import('../index.js')
apply({
  webServer: { register: ({ path, handler }) => { routes.set(path, handler); return () => routes.delete(path) } },
  tools: { register: () => () => {} },
  effect: fn => { disposers.push(fn()) },
})
async function call(body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))])
  request.url = '/dsh-xgif/files'; request.method = 'POST'
  request.headers = { 'content-type': 'application/json', host: '127.0.0.1' }
  let status, result
  const response = { writeHead: code => { status = code }, end: text => { result = JSON.parse(text) } }
  await routes.get('/dsh-xgif/files')(request, response)
  return { status, result }
}
try {
  await test('delete-post refuses library root and non-post folders', async () => {
    for (const dir of [root, join(root, 'notes')]) {
      await mkdir(dir, { recursive: true }); await writeFile(join(dir,'keep.gif'),'GIF89a fixture')
      const res = await call({ action:'delete-dir',dir })
      assert.equal(res.status,403)
      assert.equal(await readFile(join(dir,'keep.gif'),'utf8'),'GIF89a fixture')
    }
  })
  await test('partial post deletion reports failure instead of a success toast', async () => {
    const dir=join(root,'123'); await mkdir(dir)
    await writeFile(join(dir,'ok.gif'),'GIF89a fixture')
    await mkdir(join(dir,'cannot-unlink.gif'))
    const res=await call({ action:'delete-dir',dir })
    assert.equal(res.status,500)
    assert.equal(res.result.ok,false)
    assert.equal(res.result.removed,1)
    assert.equal(res.result.failed,1)
  })
  await test('clipboard route refuses invalid paths without touching native clipboard', async () => {
    for (const name of ['../keep.gif','missing.gif']) {
      assert.equal((await call({ action:'clipboard-file',dir:root,name })).status,404)
    }
    assert.equal((await call({ action:'clipboard-image',dir:root,name:'keep.gif' })).status,400)
  })
} finally {
  for (const dispose of disposers) dispose?.()
  // Only this process's mkdtemp-owned fixture; never use the real media library.
  assert.ok(fixture.startsWith(join(tmpdir(),'xgif-file-safety-')))
  await rm(fixture,{recursive:true,force:true})
}

// In-process handlers; no new HTTP server, downloads, or system clipboard writes.
