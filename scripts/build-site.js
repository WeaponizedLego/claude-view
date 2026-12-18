#!/usr/bin/env node
/* Builds the project page into _site/: the landing page (site/), plus the dashboard
   (renderer/ and lib/) so it can run live in the browser on demo data, plus the screenshots.
   GitHub Pages deploys _site (see .github/workflows/pages.yml).

   node scripts/build-site.js            build
   node scripts/build-site.js --serve N  build, then serve it on http://localhost:N          */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '_site');
const COPY = [['site', '.'], ['renderer', 'renderer'], ['lib', 'lib'], ['docs/screenshots', 'screenshots']];

fs.rmSync(OUT, { recursive: true, force: true });
for (const [from, to] of COPY) fs.cpSync(path.join(ROOT, from), path.join(OUT, to), { recursive: true });
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log('built', path.relative(ROOT, OUT));

const i = process.argv.indexOf('--serve');
if (i > 0) {
  const port = +process.argv[i + 1] || 4180;
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
  http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(OUT, p);
    if (!file.startsWith(OUT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  }).listen(port, () => console.log(`serving http://localhost:${port}/`));
}
