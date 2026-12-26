import { defineConfig } from 'vite';
import { mapAssets } from './tools/map-assets.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 仅开发时：把页面里的画布截图存到系统临时目录，方便检查画面
const shot = { name: 'shot', apply: 'serve', configureServer(s) { const dir = join(tmpdir(), 'laishen-shots'); s.middlewares.use('/__shot', (req, res) => { const n = (new URL(req.url, 'http://x').searchParams.get('n') || 'shot').replace(/[^\w-]/g, ''), b = []; req.on('data', (d) => b.push(d)); req.on('end', () => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, n + '.jpg'), Buffer.concat(b)); res.end(join(dir, n + '.jpg')); }); }); } };

export default defineConfig({ base: './', server: { port: 5188, strictPort: true }, worker: { format: 'es' }, plugins: [shot, mapAssets()], build: { target: 'es2022', chunkSizeWarningLimit: 2000 } });
