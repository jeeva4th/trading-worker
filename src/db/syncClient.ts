import 'dotenv/config';
import path from 'path';
import {
  DeviceDbBundle,
  exportDataDirBundle,
  importDataDirBundle,
  summarizePaperStateText
} from './deviceDb';

const RENDER_URL = (process.env.RENDER_URL || process.env.CLOUD_URL || '').replace(/\/+$/, '');
const SYNC_SECRET = process.env.SYNC_SECRET || '';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const INTERVAL_MS = Math.max(5000, Number(process.env.SYNC_INTERVAL_MS || 15000));

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (SYNC_SECRET) {
    h['Authorization'] = `Bearer ${SYNC_SECRET}`;
  }
  return h;
}

export async function syncOnceWithCloud(
  cloudUrl = RENDER_URL,
  dataDir = DATA_DIR,
  secret = SYNC_SECRET
): Promise<{ action: 'PUSHED_TO_CLOUD' | 'PULLED_FROM_CLOUD' | 'NOOP'; files: string[] }> {
  if (!cloudUrl) {
    throw new Error('RENDER_URL (or CLOUD_URL) is required');
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (secret) headers['Authorization'] = `Bearer ${secret}`;

  const res = await fetch(`${cloudUrl}/api/sync/export`, { headers });
  if (!res.ok) {
    throw new Error(`Cloud export HTTP ${res.status}`);
  }
  const cloudBundle = (await res.json()) as DeviceDbBundle;
  const localBundle = exportDataDirBundle(dataDir);

  const cloudStats = summarizePaperStateText(cloudBundle.files?.['paper_state.json']);
  const localStats = summarizePaperStateText(localBundle.files?.['paper_state.json']);

  const cloudLooksFresh = cloudStats.tradesCount === 0 && cloudStats.positionsCount === 0;
  const localHasHistory = localStats.tradesCount > 0 || localStats.positionsCount > 0;

  // If Render restarted fresh (e.g., free tier ephemeral disk) and device DB has saved trades/positions, restore device DB -> Render
  if (cloudLooksFresh && localHasHistory) {
    const pushRes = await fetch(`${cloudUrl}/api/sync/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify(localBundle)
    });
    if (!pushRes.ok) {
      throw new Error(`Cloud import HTTP ${pushRes.status}`);
    }
    return { action: 'PUSHED_TO_CLOUD', files: Object.keys(localBundle.files) };
  }

  // Otherwise pull cloud state/journal -> local device DB
  const written = importDataDirBundle(dataDir, cloudBundle);
  return { action: written.length > 0 ? 'PULLED_FROM_CLOUD' : 'NOOP', files: written };
}

async function runLoop() {
  if (!RENDER_URL) {
    console.error('❌ Set RENDER_URL=https://your-app.onrender.com and SYNC_SECRET=... before running sync.');
    process.exit(1);
  }

  console.log(`\n🔄 Device DB Sync Client Started`);
  console.log(`☁️  Cloud URL: ${RENDER_URL}`);
  console.log(`💾 Local DB:  ${DATA_DIR}`);
  console.log(`⏱️  Interval:  ${INTERVAL_MS / 1000}s\n`);

  const tick = async () => {
    try {
      const res = await syncOnceWithCloud(RENDER_URL, DATA_DIR, SYNC_SECRET);
      if (res.action !== 'NOOP') {
        console.log(`[${new Date().toLocaleTimeString()}] ${res.action} (${res.files.join(', ')})`);
      }
    } catch (err: any) {
      console.error(`[${new Date().toLocaleTimeString()}] Sync error: ${err?.message || err}`);
    }
  };

  await tick();
  setInterval(() => void tick(), INTERVAL_MS);
}

if (require.main === module) {
  void runLoop();
}
