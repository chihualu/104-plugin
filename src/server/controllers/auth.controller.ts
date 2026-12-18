import { setSession } from '../middleware/session';
import { isAdmin } from '../middleware/lineIdentity';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service';
import { BindRequestSchema, LineUserIdSchema, GroupUBINoSchema } from '../schemas/api.schema';
import { HR104Adapter } from '../adapters/hr104.adapter';

export class AuthController {
  static async bind(req: Request, res: Response, next: NextFunction) {
    try {
      const payload = BindRequestSchema.parse(req.body);
      const result = await AuthService.bindUser(payload.lineUserId, payload);
      setSession(res, result.token);
      res.json({ success: true, message: result.message });
    } catch (e) { next(e); }
  }

  static async checkBinding(req: Request, res: Response, next: NextFunction) {
    try {
      const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
      const { token, ...data } = await AuthService.getBindingStatus(lineUserId);
      if (!res.locals.sessionToken) setSession(res, token);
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
