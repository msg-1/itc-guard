import { config } from '../config.js';
import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { signAccessToken } from '../middleware/auth.js';
import { randomToken, sha256 } from './tokens.js';

export const REFRESH_COOKIE = 'rt';
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Two tabs refreshing at once is normal; only reuse after this window counts as theft.
export const REUSE_GRACE_MS = 10_000;

const cookieOptions = () => ({ httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/api/auth' });

export async function startSession(req, res, user, family = randomToken()) {
  const raw = randomToken();
  const session = await Session.create({
    userId: user._id,
    tokenHash: sha256(raw),
    family,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    userAgent: (req.get('user-agent') || '').slice(0, 200),
    ip: req.ip,
  });
  res.cookie(REFRESH_COOKIE, raw, { ...cookieOptions(), maxAge: REFRESH_TTL_MS });
  return { session, body: { accessToken: signAccessToken(user), user: user.toPublic() } };
}

export function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
}

export function readRefreshCookie(req) {
  const raw = req.cookies?.[REFRESH_COOKIE];
  return typeof raw === 'string' && raw.length > 0 && raw.length < 200 ? raw : null;
}

/** Rotate the refresh token. Returns the new auth body, or null if the session is not valid. */
export async function rotateSession(req, res) {
  const raw = readRefreshCookie(req);
  if (!raw) return null;
  const now = new Date();
  const tokenHash = sha256(raw);

  // Atomic claim: exactly one request can rotate a given token.
  const session = await Session.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
    { revokedAt: now }
  );
  if (!session) {
    const old = await Session.findOne({ tokenHash });
    if (old?.revokedAt && now - old.revokedAt > REUSE_GRACE_MS) {
      await Session.updateMany({ family: old.family, revokedAt: null }, { revokedAt: now });
      req.log?.warn({ userId: String(old.userId) }, 'refresh token reuse detected, session family revoked');
    }
    return null;
  }

  const user = await User.findById(session.userId);
  if (!user || user.disabled) return null;
  const { session: next, body } = await startSession(req, res, user, session.family);
  await Session.updateOne({ _id: session._id }, { replacedBy: next._id });
  return body;
}

export function revokeAllSessions(userId) {
  return Session.updateMany({ userId, revokedAt: null }, { revokedAt: new Date() });
}
