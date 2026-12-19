#!/usr/bin/env bash
set -euo pipefail

# One-shot Oracle Cloud Always Free Ubuntu deployment script for AetherQuant (trading-worker)
APP_DIR="${HOME}/trading-worker"
REPO_URL="https://github.com/jeeva4th/trading-worker.git"

echo "=== 1. Installing system packages, Node.js 22, pm2, and uv ==="
sudo apt-get update -y
sudo apt-get install -y curl git build-essential ufw
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo npm install -g pm2
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="${HOME}/.local/bin:${PATH}"
fi

echo "=== 2. Cloning or updating trading-worker ==="
if [ -d "${APP_DIR}/.git" ]; then
  cd "${APP_DIR}"
  git pull --ff-only
else
  git clone "${REPO_URL}" "${APP_DIR}"
  cd "${APP_DIR}"
fi

echo "=== 3. Installing Node dependencies & building TypeScript ==="
npm ci
npm run build

echo "=== 4. Setting up Python 3.12 .venv & Quant Bridge packages ==="
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python \
  backtesting quantstats alphalens-reloaded edgartools \
  hyperliquid-python-sdk ib_async yfinance pandas numpy scipy

echo "=== 5. Ensuring .env & data directory ==="
mkdir -p "${APP_DIR}/data"
if [ ! -f "${APP_DIR}/.env" ] && [ -f "${APP_DIR}/.env.example" ]; then
  cp "${APP_DIR}/.env.example" "${APP_DIR}/.env"
  echo "Created .env from .env.example — remember to set TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, and AUTO_START_BOT=true"
fi

echo "=== 6. Opening firewall ports 5555 & 5556 ==="
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 5555 -j ACCEPT || true
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 5556 -j ACCEPT || true

echo "=== 7. Starting trading-worker 24/7 via pm2 ==="
pm2 start ecosystem.config.cjs || pm2 restart trading-worker
pm2 save

echo "=== Done! Check status with: pm2 status ==="
