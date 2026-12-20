import { browserDevice, rememberBrowser, session, setSession } from '../middleware/session';
import { isAdmin } from '../middleware/lineIdentity';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service';
import { BindRequestSchema, LineUserIdSchema, GroupUBINoSchema } from '../schemas/api.schema';
import { HR104Adapter } from '../adapters/hr104.adapter';

export class AuthController {
  static async bind(req: Request, res: Response, next: NextFunction) {
    try {
      const payload = BindRequestSchema.parse(req.body);
      const device = browserDevice(req);
      const result = await AuthService.bindUser(payload.lineUserId, payload, session(req), device);
      setSession(res, result.token);
      rememberBrowser(res, device.key);
      res.json({ success: true, message: result.message });
    } catch (e) { next(e); }
  }

  static async checkBinding(req: Request, res: Response, next: NextFunction) {
    try {
      const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
      const fresh = res.locals.lineVerified === true;
      const device = fresh ? browserDevice(req) : undefined;
      const { token, ...data } = await AuthService.getBindingStatus(lineUserId, fresh, session(req), device);
      if (fresh) setSession(res, token);
      if (token && device) rememberBrowser(res, device.key);
      res.json({ success: true, data: { ...data, admin: isAdmin(lineUserId) } });
    } catch (e) { next(e); }
  }

  static async getCompanies(req: Request, res: Response, next: NextFunction) {
    try {
      const groupUBINo = GroupUBINoSchema.parse(req.query.groupUBINo);
      const list = await HR104Adapter.getCompanyList(groupUBINo);
      res.json({ success: true, data: list });
    } catch (e) { next(e); }
  }
}
