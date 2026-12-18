// Local web server for the store images: serves the project folder on 127.0.0.1 only.
// popup.html is served with popup-stub.js added in front of its own scripts, so the real popup
// runs in an ordinary page with a fake chrome.* API (see popup-stub.js).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
};

const STUB = '<script src="/tools/store-images/popup-stub.js"></script>';

export function startServer({ root, port }) {
  root = path.resolve(root);
  const server = http.createServer((req, res) => {
    let rel;
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.statusCode = 400;
      return res.end();
    }
    const file = path.join(root, rel);
    // Nothing outside the project, and no hidden folders such as .git.
    if (!file.startsWith(root + path.sep) || rel.split('/').some((p) => p.startsWith('.'))) {
      res.statusCode = 403;
      return res.end();
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404;
      return res.end();
    }
    let body = fs.readFileSync(file);
    if (rel === '/popup.html') {
      const html = body.toString('utf8');
      // The stub must run before popup.js (a module, so it runs after every classic script).
      if (!html.includes('<link')) {
        res.statusCode = 500;
        return res.end('popup.html changed: no <link> to put the stub in front of');
      }
      body = html.replace('<link', `${STUB}\n  <link`);
    }
    res.setHeader('content-type', (TYPES[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
