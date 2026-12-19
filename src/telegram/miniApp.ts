import crypto from 'crypto';

/**
 * Verifies Telegram Mini App `window.Telegram.WebApp.initData` using HMAC-SHA256
 * per Telegram's official specification:
 *   secret_key = HMAC-SHA256("WebAppData", botToken)
 *   hash = HMAC-SHA256(secret_key, data_check_string)
 */
export function verifyTelegramWebAppInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds = 86400,
  nowSec = Math.floor(Date.now() / 1000)
): { valid: boolean; userId?: string; username?: string; reason?: string } {
  if (!initData || !botToken) {
    return { valid: false, reason: 'Missing initData or botToken' };
  }

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return { valid: false, reason: 'Missing hash in initData' };

    const authDate = Number(params.get('auth_date') || 0);
    if (authDate > 0 && maxAgeSeconds > 0 && nowSec - authDate > maxAgeSeconds) {
      return { valid: false, reason: 'Telegram Mini App initData expired' };
    }

    const pairs: string[] = [];
    for (const [k, v] of params.entries()) {
      if (k !== 'hash') pairs.push(`${k}=${v}`);
    }
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'Invalid HMAC-SHA256 signature' };
    }

    let userId: string | undefined;
    let username: string | undefined;
    const userRaw = params.get('user');
    if (userRaw) {
      const userObj = JSON.parse(userRaw);
      if (userObj?.id !== undefined) userId = String(userObj.id);
      if (userObj?.username) username = String(userObj.username);
    }

    return { valid: true, userId, username };
  } catch (err: any) {
    return { valid: false, reason: err?.message || 'Malformed initData' };
  }
}
