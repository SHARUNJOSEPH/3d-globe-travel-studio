import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CANDIDATE_FILES = [
  path.join(__dirname, 'dist', 'index.html'),
  path.join(__dirname, 'standalone', '3D-Globe-Travel-Studio.html')
];

const PORT = Number.parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

function readAppHtml() {
  for (const filePath of CANDIDATE_FILES) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath);
    }
  }
  return null;
}

let cachedHtml = readAppHtml();

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0];

  if (reqPath === '/healthz' || reqPath === '/_ah/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  const body = cachedHtml || readAppHtml();
  if (!body) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Build output missing. Run npm run build first.');
    return;
  }
  cachedHtml = body;

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
});

server.listen(PORT, HOST, () => {
  console.log(`3D Globe Travel Studio running locally at http://localhost:${PORT}`);
});
