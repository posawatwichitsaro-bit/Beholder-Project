/**
 * Second half of `pnpm build`: write a Brotli and a gzip copy next to every text file in dist/,
 * so the server never compresses a static file while a table is playing. See server/static.ts.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { compressible } from '../server/static.ts'

const root = process.argv[2] ?? 'dist'
const brotli = promisify(brotliCompress), zip = promisify(gzip)
const files = (await readdir(root, { recursive: true })).filter(name => compressible.test(name))
const total = { plain: 0, br: 0, gz: 0 }
await Promise.all(files.map(async name => {
  const path = join(root, name)
  const plain = await readFile(path)
  const [br, gz] = await Promise.all([
    brotli(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length } }),
    zip(plain, { level: 9 })
  ])
  total.plain += plain.length
  total.br += br.length
  total.gz += gz.length
  await Promise.all([writeFile(path + '.br', br), writeFile(path + '.gz', gz)])
}))
const kb = (bytes: number) => Math.round(bytes / 1000) + ' kB'
console.log(`compressed ${files.length} files: ${kb(total.plain)} → br ${kb(total.br)}, gzip ${kb(total.gz)}`)
