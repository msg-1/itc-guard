import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { User, isPro } from '../models/User.js';
import { AppError } from '../lib/errors.js';

const JWT_OPTS = { issuer: 'itcguard', audience: 'itcguard-api' };

/** Short-lived access token. The client keeps it in memory only. */
export function signAccessToken(user) {
  return jwt.sign({ tv: user.tokenVersion }, config.jwtSecret, {
    ...JWT_OPTS,
    subject: String(user._id),
    expiresIn: '15m',
    algorithm: 'HS256',
  });
}

export async function requireAuth(req, _res, next) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
  let payload;
  try {
    payload = jwt.verify(header.slice(7), config.jwtSecret, { ...JWT_OPTS, algorithms: ['HS256'] });
  } catch {
    throw new AppError(401, 'Session expired', 'TOKEN_INVALID');
  }
  const user = await User.findById(payload.sub);
  if (!user || user.disabled || user.tokenVersion !== payload.tv) {
    throw new AppError(401, 'Session expired', 'TOKEN_INVALID');
  }
  req.user = user;
  next();
}

export const requireRole = (role) => (req, _res, next) => {
  if (req.user?.role !== role) throw new AppError(403, 'Forbidden', 'FORBIDDEN');
  next();
};

export function requireVerified(req, _res, next) {
  if (!req.user?.emailVerified) throw new AppError(403, 'Please verify your email first', 'EMAIL_UNVERIFIED');
  next();
}

export function requirePro(req, _res, next) {
  if (!isPro(req.user)) throw new AppError(402, 'Pro plan required', 'PRO_REQUIRED');
  next();
}

/**
 * CSRF guard for endpoints authenticated by the refresh cookie. Browsers cannot send this
 * custom header cross-origin without a CORS preflight, which our CORS allowlist rejects.
 */
export function requireXhr(req, _res, next) {
  if (req.get('x-requested-with') !== 'XMLHttpRequest') throw new AppError(403, 'Forbidden', 'CSRF');
  next();
}
