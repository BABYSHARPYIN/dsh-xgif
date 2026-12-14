import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'

// No path interpolation, shell, bitmap conversion, or text-path fallback.
// A file reference keeps animated GIF and video data intact. The receiving app
// decides whether it accepts a pasted file; successful writing is not proof of that.
const SCRIPT = 'on run argv\nset the clipboard to (POSIX file (item 1 of argv))\nend run'

export async function copyFileToPasteboard (full, { platform = process.platform, run = execFile } = {}) {
  if (platform !== 'darwin') throw new Error('文件剪贴板目前仅支持 macOS / File clipboard requires macOS')
  if (typeof full !== 'string' || !isAbsolute(full) || full.includes('\0')) throw new Error('Invalid clipboard file path')
  await new Promise((resolve, reject) => {
    run('/usr/bin/osascript', ['-e', SCRIPT, full], { timeout: 8000, maxBuffer: 16384 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message || error).trim().slice(0, 200)))
      else resolve()
    })
  })
}
