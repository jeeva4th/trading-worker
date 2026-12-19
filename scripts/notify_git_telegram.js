#!/usr/bin/env node
/**
 * Sends a formatted HTML Telegram notification for git commits, git pushes,
 * or manual task completions without blocking git operations if offline.
 *
 * Usage:
 *   node scripts/notify_git_telegram.js --event=commit
 *   node scripts/notify_git_telegram.js --event=push --remote=origin
 *   node scripts/notify_git_telegram.js --title="Task Complete" --message="..."
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const dataDir = process.env.DATA_DIR || path.join(repoRoot, 'data');
const cfgPath = path.join(dataDir, 'telegram_config.json');

function argVal(prefix) {
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : '';
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function gitCmd(args) {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function main() {
  if (!fs.existsSync(cfgPath)) return;
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    return;
  }
  const botToken = process.env.TELEGRAM_BOT_TOKEN || cfg.botToken;
  const chatId = process.env.ALLOWED_CHAT_ID || cfg.chatId;
  if (cfg.enabled === false || !botToken || !chatId) return;

  const ev = argVal('--event=') || 'update';
  const customTitle = argVal('--title=');
  const customMsg = argVal('--message=');
  const remote = argVal('--remote=') || 'origin';

  const branch = gitCmd(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const shortSha = gitCmd(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const subject = gitCmd(['log', '-1', '--pretty=%s']) || 'No commit message';
  const author = gitCmd(['log', '-1', '--pretty=%an']) || 'unknown';
  const statLines = gitCmd(['show', '--stat', '--oneline', '-1']).split(/\r?\n/);
  const summaryLine = statLines[statLines.length - 1] || '';

  const dedupFile = path.join(dataDir, '.last_git_tg.json');
  const dedupKey = `${ev}:${shortSha}`;
  try {
    if ((ev === 'commit' || ev === 'push') && fs.existsSync(dedupFile)) {
      const prev = JSON.parse(fs.readFileSync(dedupFile, 'utf8'));
      if (prev.key === dedupKey && Date.now() - (prev.at || 0) < 30_000) {
        return;
      }
    }
  } catch { /* ignore */ }

  let html;
  if (customMsg) {
    html = `🚀 <b>${escapeHtml(customTitle || 'AetherQuant Update')}</b>\n${escapeHtml(customMsg)}`;
  } else if (ev === 'push') {
    html = [
      `🚀 <b>GitHub Push (${escapeHtml(remote)}/${escapeHtml(branch)})</b>`,
      `• <b>Commit:</b> <code>${escapeHtml(shortSha)}</code> by ${escapeHtml(author)}`,
      `• <b>Message:</b> ${escapeHtml(subject)}`,
      summaryLine ? `• <b>Diff:</b> <code>${escapeHtml(summaryLine)}</code>` : ''
    ].filter(Boolean).join('\n');
  } else {
    html = [
      `✅ <b>Git Commit (${escapeHtml(branch)})</b>`,
      `• <b>SHA:</b> <code>${escapeHtml(shortSha)}</code> by ${escapeHtml(author)}`,
      `• <b>Message:</b> ${escapeHtml(subject)}`,
      summaryLine ? `• <b>Diff:</b> <code>${escapeHtml(summaryLine)}</code>` : ''
    ].filter(Boolean).join('\n');
  }

  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    }),
    signal: AbortSignal.timeout(5000)
  });

  if (res.ok && (ev === 'commit' || ev === 'push')) {
    try {
      fs.writeFileSync(dedupFile, JSON.stringify({ key: dedupKey, at: Date.now() }), 'utf8');
    } catch { /* ignore */ }
  }
}

main().catch(() => {});
