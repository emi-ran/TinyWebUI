import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const API = process.env.TINYWEBUI_API || 'http://127.0.0.1:7777';
const pdfAssets = resolve(here('../node_modules/pdfjs-dist'));
const pdfFiles = ['cmaps', 'standard_fonts'].flatMap(dir => readdirSync(resolve(pdfAssets, dir)).map(name => `${dir}/${name}`));

// The page is built into ../dist, which the server serves (server/http.ts) and the
// npm package ships. `web/public` (themes, icons) is copied over as is.
export default defineConfig({
  root: here('.'),
  plugins: [vue(), {
    name: 'pdf-assets',
    buildStart() {
      for (const file of pdfFiles) this.emitFile({ type: 'asset', fileName: `pdfjs/${file}`, source: readFileSync(resolve(pdfAssets, file)) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = req.url?.split('?')[0]?.replace(/^\/pdfjs\//, '');
        if (!file || !pdfFiles.includes(file)) return next();
        res.setHeader('content-type', 'application/octet-stream');
        res.end(readFileSync(resolve(pdfAssets, file)));
      });
    }
  }],
  build: {
    outDir: here('../dist'),
    emptyOutDir: true,
    // The server's CSP has no 'unsafe-inline': every script and stylesheet has
    // to be a file, never inlined into index.html.
    assetsInlineLimit: 0,
    sourcemap: false,
    // Vue, Pinia and marked are bundled and minified, which drops their notices;
    // their MIT licenses require the notice to travel with every copy.
    license: { fileName: 'third-party-licenses.md' }
  },
  server: {
    port: 5173,
    // `npm run dev` runs the API on 7777. Its cross-site guard (server/http.ts)
    // refuses a POST whose Origin is not its own host, so the proxy presents
    // every request as coming from the API's own origin.
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', (req) => { if (req.getHeader('origin')) req.setHeader('origin', API); })
      }
    }
  }
});
