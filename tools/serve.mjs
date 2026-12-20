#!/usr/bin/env node
// Serve dist/ locally, roughly like Cloudflare Pages: "/" serves index.html
// and the rules in dist/_headers (CSP, caching) are applied, so problems
// with the Content-Security-Policy show up before deploying.
//
//   node tools/serve.mjs [--port 8788] [--dir dist] [--no-headers]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.gz': 'application/gzip',
  '.md': 'text/markdown; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.c': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.cfg': 'text/plain; charset=utf-8',
};

/** Parse a Cloudflare Pages _headers file into [{pattern: RegExp, headers: [[name, value]], detach: [name]}]. */
export function parseHeaders(text) {
  const rules = [];
  let rule = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const source = line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      rule = { pattern: new RegExp(`^${source}$`), headers: [], detach: [] };
      rules.push(rule);
    } else if (rule) {
      const t = line.trim();
      if (t.startsWith('!')) rule.detach.push(t.slice(1).trim().toLowerCase());
      else {
        const i = t.indexOf(':');
        if (i > 0) rule.headers.push([t.slice(0, i).trim(), t.slice(i + 1).trim()]);
      }
    }
  }
  return rules;
}

export function headersFor(rules, urlPath) {
  const out = new Map(); // lower-case name -> [name, value]
  for (const rule of rules) {
    if (!rule.pattern.test(urlPath)) continue;
    for (const name of rule.detach) out.delete(name);
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      out.set(key, out.has(key) ? [name, `${out.get(key)[1]}, ${value}`] : [name, value]);
    }
  }
  return Object.fromEntries([...out.values()]);
}

export function serve({ dir = path.join(ROOT, 'dist'), port = 8788, host = '127.0.0.1', applyHeaders = true } = {}) {
  const root = path.resolve(dir);
  const headersFile = path.join(root, '_headers');
  const server = http.createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = path.normalize(path.join(root, urlPath.endsWith('/') ? `${urlPath}index.html` : urlPath));
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(403).end();
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    fs.readFile(file, (err, data) => {
      const extra = applyHeaders && fs.existsSync(headersFile)
        ? headersFor(parseHeaders(fs.readFileSync(headersFile, 'utf8')), urlPath)
        : {};
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...extra }).end('not found');
        return;
      }
      res.writeHead(200, {
        'Cache-Control': 'no-cache',
        ...extra,
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': data.length,
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  });
  server.listen(port, host, () => {
    console.log(`serving ${path.relative(process.cwd(), root) || '.'} on http://${host === '127.0.0.1' ? 'localhost' : host}:${server.address().port}`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  serve({
    dir: opt('--dir', path.join(ROOT, 'dist')),
    port: Number(opt('--port', process.env.PORT || 8788)),
    applyHeaders: !args.includes('--no-headers'),
  });
}
