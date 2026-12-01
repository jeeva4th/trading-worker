import 'dotenv/config';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { URL } from 'url';
import { exportDataDirBundle, importDataDirBundle, isAllowedDbFile } from './deviceDb';

const DB_PORT = Number(process.env.DEVICE_DB_PORT || 5599);
const DB_HOST = process.env.DEVICE_DB_HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const SYNC_SECRET = process.env.SYNC_SECRET || '';

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function isAuthorized(req: http.IncomingMessage, secret: string): boolean {
  if (!secret) return true;
  const auth = req.headers['authorization'] || '';
  return auth === `Bearer ${secret}`;
}

export function startDeviceDbServer(port = DB_PORT, host = DB_HOST, dataDir = DATA_DIR, secret = SYNC_SECRET): http.Server {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/db/health' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, dataDir, timestamp: Date.now() });
      return;
    }

    if (!isAuthorized(req, secret)) {
      sendJson(res, 401, { error: 'Unauthorized: invalid SYNC_SECRET' });
      return;
    }

    try {
      if (url.pathname === '/db/bundle' && req.method === 'GET') {
        sendJson(res, 200, exportDataDirBundle(dataDir));
        return;
      }

      if (url.pathname === '/db/bundle' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const written = importDataDirBundle(dataDir, body);
        sendJson(res, 200, { ok: true, written });
        return;
      }

      if (url.pathname.startsWith('/db/file/') && req.method === 'PUT') {
        const name = decodeURIComponent(url.pathname.slice('/db/file/'.length));
        if (!isAllowedDbFile(name)) {
          sendJson(res, 400, { error: `Unsupported db file: ${name}` });
          return;
        }
        const body = JSON.parse((await readBody(req)) || '{}');
        if (typeof body.content !== 'string') {
          sendJson(res, 400, { error: 'content string required' });
          return;
        }
        const written = importDataDirBundle(dataDir, { version: 1, updatedAt: Date.now(), files: { [name]: body.content } });
        sendJson(res, 200, { ok: true, written });
        return;
      }

      if (url.pathname.startsWith('/db/append/') && req.method === 'POST') {
        const name = decodeURIComponent(url.pathname.slice('/db/append/'.length));
        if (!isAllowedDbFile(name) || !name.endsWith('.jsonl')) {
          sendJson(res, 400, { error: `Unsupported jsonl file: ${name}` });
          return;
        }
        const body = JSON.parse((await readBody(req)) || '{}');
        if (typeof body.line !== 'string') {
          sendJson(res, 400, { error: 'line string required' });
          return;
        }
        const target = path.join(dataDir, name);
        const line = body.line.endsWith('\n') ? body.line : `${body.line}\n`;
        fs.appendFileSync(target, line, 'utf-8');
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Internal device DB error' });
    }
  });

  server.listen(port, host, () => {
    console.log(`\n💾 Device Database Server Running!`);
    console.log(`📁 Data Dir: ${dataDir}`);
    console.log(`🔌 Listening: http://${host}:${port}/db/health`);
    if (!SYNC_SECRET) {
      console.log(`⚠️  SYNC_SECRET is empty — set SYNC_SECRET before exposing via tunnel!`);
    }
  });

  return server;
}

if (require.main === module) {
  startDeviceDbServer();
}
