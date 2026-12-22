import { defineConfig, normalizePath, type Plugin } from 'vite';
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import typegpu from 'unplugin-typegpu/vite';
import { hotScenes } from './scripts/vite-hot';

// The project root (one level up) holds audio/, data/ and assets/ (and refs/: reference films' music for ?song=); serve them next to the app.
// No directory symlinks under public/ (Git and some tools on Windows turn them into plain files): requests are
// rewritten to the root through Vite's /@fs/, and builds copy the folders (upstream pdoom-video fix #2).
const repoRoot = path.resolve(import.meta.dirname, '..');
const assetDirs = ['audio', 'data', 'assets', 'refs'];

function repoAssets(): Plugin {
  return {
    name: 'repo-assets',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (assetDirs.some((dir) => req.url?.startsWith(`/${dir}/`))) {
          req.url = `/@fs/${encodeURI(normalizePath(repoRoot))}${req.url}`;
        }
        next();
      });
    },
    writeBundle(options) {
      if (!options.dir) return;
      for (const dir of assetDirs) {
        const src = path.join(repoRoot, dir);
        if (existsSync(src)) cpSync(src, path.join(options.dir, dir), { recursive: true });
      }
    },
  };
}

// Model decoders (engine/model.ts): /__three/draco/ and /__three/basis/ are three's own Draco and KTX2 decoders
// (node_modules/three/examples/jsm/libs), served as files because the loaders fetch them at run time.
const threeLibs = path.resolve(import.meta.dirname, 'node_modules/three/examples/jsm/libs');
function threeDecoders(): Plugin {
  return {
    name: 'three-decoders',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url?.startsWith('/__three/')) req.url = `/@fs/${encodeURI(normalizePath(threeLibs))}/${req.url.slice('/__three/'.length)}`;
        next();
      });
    },
    writeBundle(options) {
      if (!options.dir) return;
      for (const dir of ['draco', 'basis']) {
        const src = path.join(threeLibs, dir);
        if (existsSync(src)) cpSync(src, path.join(options.dir, '__three', dir), { recursive: true });
      }
    },
  };
}

// 预览和导出共用的数据文件，当数据读、不当模块 import，改了不会整页刷新：
//   GET /__tracks 可拖的关键帧（src/tracks.json，engine/tracks.ts），POST 写回去（预览里的曲线编辑器存在这里）
//   GET /__grade  逐镜调色（src/grade.json，engine/grade.ts），由拟合工具或人直接改文件
const tracksFile = path.resolve(import.meta.dirname, 'src/tracks.json'), gradeFile = path.resolve(import.meta.dirname, 'src/grade.json');
const EMPTY_TRACKS = '{\n "version": 1,\n "tracks": {}\n}\n';
const readData = (file: string, empty: string) => (existsSync(file) ? readFileSync(file, 'utf8') : empty);
function dataFiles(): Plugin {
  return {
    name: 'data-files',
    configureServer(server) {
      const send = (res: ServerResponse, text: string) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(text);
      };
      server.middlewares.use('/__grade', (_req, res) => send(res, readData(gradeFile, '{}')));
      server.middlewares.use('/__tracks', (req, res) => {
        if (req.method === 'POST') {
          let body = '';
          req.on('data', (c) => { body += c; });
          req.on('end', () => {
            try {
              const j = JSON.parse(body);
              if (!j || typeof j !== 'object' || typeof j.tracks !== 'object') throw new Error('need { tracks: {...} }');
              const tmp = tracksFile + '.tmp';
              writeFileSync(tmp, JSON.stringify(j, null, 1) + '\n', 'utf8');
              renameSync(tmp, tracksFile);
              res.statusCode = 200; res.end('{"ok":true}');
            } catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: String(e) })); }
          });
          return;
        }
        send(res, readData(tracksFile, EMPTY_TRACKS));
      });
    },
    writeBundle(options) {
      if (!options.dir) return;
      writeFileSync(path.join(options.dir, '__tracks'), readData(tracksFile, EMPTY_TRACKS));
      writeFileSync(path.join(options.dir, '__grade'), readData(gradeFile, '{}'));
    },
  };
}

export default defineConfig({
  root: '.',
  publicDir: 'public',
  // typegpu: compiles 'use gpu' functions (the vendored shaders library, src/library/vendor/shaders, see its VENDOR.md) to WGSL
  plugins: [repoAssets(), threeDecoders(), dataFiles(), hotScenes(import.meta.dirname, { [tracksFile]: 'pdoom:tracks', [gradeFile]: 'pdoom:grade' }), typegpu()],
  // PDOOM_NO_HMR=1: no live reload (export renders must not reload mid-run when a file changes)
  server: { port: 5173, strictPort: false, hmr: process.env.PDOOM_NO_HMR ? false : undefined, fs: { allow: [repoRoot] } },
  resolve: { alias: { '@root': repoRoot, '@coreroot': path.resolve(import.meta.dirname, 'src/library/vendor/shaders') } },
  build: { target: 'esnext', assetsInlineLimit: 0 },
});
