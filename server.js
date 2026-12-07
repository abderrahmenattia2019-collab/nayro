/**
 * NAYRO static server.
 * Serves the built website from ./dist with a single-page-app fallback.
 */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'dist')
const port = Number(process.env.PORT) || 3000

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function resolveSafe(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^([.]{2}[/\\])+/, '')
  const target = join(root, clean)
  return target.startsWith(root + sep) || target === root ? target : root
}

const server = createServer(async (req, res) => {
  try {
    let filePath = resolveSafe(req.url || '/')
    let info = await stat(filePath).catch(() => null)

    if (!info || info.isDirectory()) {
      filePath = join(root, 'index.html')
      info = await stat(filePath)
    }

    const body = await readFile(filePath)
    const ext = extname(filePath).toLowerCase()
    const isHtml = ext === '.html'

    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': body.byteLength,
      'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('نايرو: ما نجمناش نعرضو الصفحة توّا.')
  }
})

server.listen(port, '0.0.0.0', () => {
  console.log(`NAYRO website running on http://0.0.0.0:${port}`)
})
