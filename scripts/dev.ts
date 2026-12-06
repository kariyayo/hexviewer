import homepage from '../src/index.html';

const port = Number(process.env.PORT ?? 3000);

const server = Bun.serve({
  port,
  routes: {
    '/': homepage,
  },
  development: {
    hmr: true,
    console: true,
  },
});

console.log(`HexViewer dev server running at ${server.url}`);
