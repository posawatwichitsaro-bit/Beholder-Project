import { createApp } from './app.ts'
import { migrate, postgres } from './store.ts'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const database = postgres(process.env.DATABASE_URL)
await migrate(database)
const server = await createApp(database, process.env.ASSET_DIR ?? '.data/maps')
// Keep idle connections longer than clients do (Node closes them after 5 s): a client reusing a socket just as the
// server drops it gets "socket hang up" (ECONNRESET) — seen as the flaky 0.20 browser test (0.32).
server.keepAliveTimeout = 65_000
server.headersTimeout = 66_000
server.listen(Number(process.env.PORT ?? '3000'), '0.0.0.0', () => console.log('Beholder is ready'))
