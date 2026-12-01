# Running AetherQuant Trading Worker 24/7 for FREE (Even When Your Laptop Is Off)

Your laptop cannot execute trades while powered off or asleep. To trade 24/7 and access the dashboard + Telegram bot from anywhere at any time, host this repository on a free cloud platform.

> **Important:** Run Telegram command polling on **one machine at a time**. Once your cloud server is live with `TELEGRAM_POLLING=true`, stop your local laptop worker (or set `TELEGRAM_POLLING=false` locally) so Telegram doesn't return `409 Conflict`.

---

## Required Environment Variables

Set these on your cloud host (never commit secrets to Git):

| Variable | Value | Purpose |
| :--- | :--- | :--- |
| `AUTO_START_BOT` | `true` | Automatically starts scanning & trading on boot |
| `PORT` | `5555` *(or platform default)* | Dashboard & API port |
| `HOST` | `0.0.0.0` | Public network bind |
| `DATA_DIR` | `./data` *(or `/data` on a volume)* | Stores state & journal |
| `TELEGRAM_BOT_TOKEN` | Your `@BotFather` token | Enables Telegram alerts + AI Chat Agent |
| `TELEGRAM_CHAT_ID` | Your numeric Telegram Chat ID | Target chat for alerts & commands |
| `TELEGRAM_POLLING` | `true` | Enables two-way Telegram commands & chat |
| `GEMINI_API_KEY` *(optional)* | Your Gemini/Groq/OpenAI key | Optional LLM enrichment (built-in Quant Agent works without a key) |

---

## Option 1 — Render Free ($0, No Credit Card, Singapore Region)

`render.yaml` is pre-configured for **Render Free** in **Singapore** (important: Binance blocks US IPs, so Singapore avoids HTTP 451).

1. Go to [render.com](https://render.com) → sign in with GitHub → **New + → Blueprint** (or **Web Service**).
2. Select your `jeeva4th/trading-worker` repository.
3. Add the environment variables `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (and `AUTO_START_BOT=true`).
4. Deploy — Render gives you a live URL like `https://aetherquant-trading-worker.onrender.com`.
5. **Keep it awake 24/7 for free:** Render Free sleeps after 15 minutes of no HTTP traffic (and gives 750 free hours/month = full month). Create a free monitor at [cron-job.org](https://cron-job.org) or [uptimerobot.com](https://uptimerobot.com) to `GET https://<your-app>.onrender.com/api/health` every **5 minutes**.

---

## Use Your Laptop/PC as the Persistent Database + Render Cloud as Server

Render Free does not include a persistent disk, so `trading-worker` includes a built-in **Device Database Sync** bridge so your PC's `data/` folder stores all trades, balances, and configs while Render executes trades 24/7:

### Mode A — Zero-Tunnel Outbound Sync (Recommended, No Port Forwarding)
1. On Render, set environment variable **`SYNC_SECRET`** to any strong password (e.g. `my-secret-key-123`).
2. On your Windows PC, add to `C:\Users\Jeeva\trading-worker\.env`:
   ```env
   RENDER_URL=https://your-render-app.onrender.com
   SYNC_SECRET=my-secret-key-123
   TELEGRAM_POLLING=false
   ```
3. Run `npm run sync-device` (or `start-device-sync.cmd`) on your PC:
   - Whenever your PC is ON, it automatically pulls every trade, position, and journal entry from Render into `C:\Users\Jeeva\trading-worker\data\`.
   - If Render ever cold-restarts with an empty portfolio, your PC automatically restores your saved portfolio back up to Render.
   - If your PC is OFF, Render continues trading uninterrupted 24/7 and syncs everything down when your PC turns back on.

### Mode B — Direct Remote Device DB (`REMOTE_DB_URL` via Tunnel)
If you expose `npm run device-db` (port `5599`) from your PC via a persistent tunnel (e.g., Cloudflare Tunnel), set `REMOTE_DB_URL=https://your-tunnel-url` and `SYNC_SECRET=...` on Render so Render hydrates from your PC on boot and replicates writes live.

---

## Option 2 — Oracle Cloud Always Free VM ($0 Forever, Never Sleeps, Persistent Disk)

Best if you want a permanent VM with persistent `data/` storage and zero spin-down:

1. Create an **Oracle Cloud Always Free** account in **Mumbai**, **Hyderabad**, or **Singapore** (non-US so Binance works).
2. Launch an Always Free Ubuntu VM and open TCP port `5555` (or put Nginx/Caddy in front).
3. SSH in and run:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
sudo npm install -g pm2

git clone https://github.com/jeeva4th/trading-worker.git
cd trading-worker
npm ci
npm run build

cp .env.example .env
nano .env   # Fill in TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID

pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

---

## Option 3 — Koyeb / Fly.io / Railway

- **Koyeb Free** (`Dockerfile`): Pick **Frankfurt (`fra`)** region (non-US for Binance), port `5555`, healthcheck `/api/health`.
- **Fly.io** (`fly.toml`): `fly launch --no-deploy`, `fly volumes create trading_worker_data --size 1 --region sin`, `fly secrets set TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=...`, `fly deploy`.
- **Railway** (`railway.json`): Connect `jeeva4th/trading-worker`, mount volume at `/app/data`, set `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID`.
