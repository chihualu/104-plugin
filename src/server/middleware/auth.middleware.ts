import { session, setSession } from './session';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service';

declare global {
  namespace Express {
    interface Request {
      user?: any;
    }
  }
}

export const authenticate = async (req: Request, res: Response, next: NextFunction) => {
  const token = session(req);
  if (token) {
    try {
      const decoded = await AuthService.verifyToken(token, (value, ttl) => setSession(res, value, ttl));
      req.user = decoded;
      return next();
    } catch (e) {
      // Token invalid
      return res.status(401).json({ success: false, message: 'Invalid Token' });
    }
  }
  // Missing session cookie → reject (strict auth).
  return res.status(401).json({ success: false, message: 'Authorization required' });
};

// Require a configured secret for manual monthly checks.
export const internalAuth = (req: Request, res: Response, next: NextFunction) => {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return res.sendStatus(403);
  const provided = req.headers['x-internal-secret'];
  // Only accept a single string header; reject multi-valued (array) headers to
  // avoid header-smuggling ambiguity across proxies (some pick first, some last).
  if (typeof provided === 'string' && provided === secret) return next();
  return res.status(403).json({ success: false, message: 'Forbidden: invalid internal secret' });
};
