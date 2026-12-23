import express from 'express'
import type { Request, Response } from 'express'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

/** Built files that get a .br and .gz copy from scripts/compress-dist.ts. Pictures are already compressed. */
export const compressible = /\.(?:js|mjs|css|svg|json|html)$/
/** In order of preference: Brotli is the smaller one, and browsers offer it over HTTPS only. */
const encodings = [['br', '.br'], ['gzip', '.gz']] as const

/**
 * The built client: files from `dist`, and index.html for every page address.
 * A copy compressed at build time is sent when the browser accepts it; without one the plain file goes out.
 */
export function clientRoutes(dist: string) {
  const root = resolve(dist)
  const assets = resolve(root, 'assets') + sep
  const router = express.Router()
  const files = express.static(root, {
    setHeaders(res: Response, path) {
      const encoding = res.locals.encoding as string | undefined
      const original = encoding ? path.slice(0, -extname(path).length) : path
      if (encoding) res.type(extname(original)).set('Content-Encoding', encoding)
      if (compressible.test(original)) res.vary('Accept-Encoding')
      // Vite puts a content hash in every name under /assets/. Other names stay the same when the content changes,
      // so browsers ask again each time (a 304 when nothing changed).
      res.set('Cache-Control', original.startsWith(assets) ? 'public, max-age=31536000, immutable' : 'no-cache')
    }
  })
  /** Point the request at the compressed copy of `path`, if there is one this browser takes. */
  async function choose(req: Request, res: Response, path: string) {
    req.url = path
    if (!compressible.test(path)) return
    const file = resolve(root, '.' + path)
    if (!file.startsWith(root + sep)) return
    for (const [encoding, extension] of encodings) {
      if (!req.acceptsEncodings(encoding) || !await stat(file + extension).then(found => found.isFile(), () => false)) continue
      req.url = path + extension
      res.locals.encoding = encoding
      return
    }
  }
  router.get('/{*path}', async (req, res, next) => {
    await choose(req, res, req.path === '/' ? '/index.html' : req.path)
    files(req, res, next)
  })
  // After a release an old script name must fail, not come back as a page.
  router.use('/assets', (_req, res) => { res.set('Cache-Control', 'no-store').sendStatus(404) })
  router.get('/{*path}', async (req, res, next) => {
    if (req.path.startsWith('/api/')) return void res.sendStatus(404)
    await choose(req, res, '/index.html')
    files(req, res, next)
  })
  return router
}

const brotli = promisify(brotliCompress), zip = promisify(gzip)
/** Below this a compressed answer saves no round trip. */
const smallest = 4096

/**
 * `res.json` for the answers that can reach a megabyte (a whole room), compressed off the main thread.
 * Cache-Control is left as the /api middleware set it: private, no-store.
 * A client that names the answer it already has (If-None-Match) gets an empty 304 when nothing changed.
 */
export async function sendLargeJson(req: Request, res: Response, value: unknown) {
  const body = Buffer.from(JSON.stringify(value))
  const tag = 'W/"' + createHash('sha1').update(body).digest('base64url') + '"'
  res.vary('Accept-Encoding').set('ETag', tag)
  if (req.headers['if-none-match'] === tag) return void res.status(304).end()
  res.type('json')
  const encoding = body.length >= smallest && (req.acceptsEncodings('br') || req.acceptsEncodings('gzip'))
  if (!encoding) return void res.send(body)
  const packed = encoding === 'br'
    ? await brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
    : await zip(body, { level: 4 })
  res.set('Content-Encoding', encoding).send(packed)
}
