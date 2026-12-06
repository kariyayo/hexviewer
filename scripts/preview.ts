import { join, normalize } from 'node:path';

const DIST_DIR = join(import.meta.dir, '..', 'dist');
const port = Number(process.env.PORT ?? 4173);

const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const safePath = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const filePath = join(DIST_DIR, safePath);
    const file = Bun.file(filePath);

    if (await file.exists()) {
      return new Response(file);
    }

    return new Response('Not Found', { status: 404 });
  },
});

console.log(`HexViewer production preview running at ${server.url}`);
