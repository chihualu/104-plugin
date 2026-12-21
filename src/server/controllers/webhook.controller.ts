import { Request, Response } from 'express';
import crypto from 'crypto';
import { logger } from '../utils/logger';
import { LineBotService } from '../services/lineBot.service';

import { LRUCache } from 'lru-cache';
const seen = new LRUCache<string, boolean>({ max: 10000, ttl: 86400000 });
const CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET || '';

export class WebhookController {

  static async handleWebhook(req: Request, res: Response) {
    // 1. Signature Validation
    const signature = req.headers['x-line-signature'] as string;
    const body = (req as any).rawBody || JSON.stringify(req.body);
    
    if (!WebhookController.validateSignature(body, signature)) {
        logger.warn('Invalid LINE Signature');
        return res.status(403).send('Invalid Signature');
    }

    const events = req.body?.events;
    if (!Array.isArray(events) || events.length > 100) return res.sendStatus(400);
    
    // 2. Process Events
    try {
        await Promise.all(events.map(async (event: any) => {
            const id = event?.webhookEventId;
            if (typeof id !== 'string' || !event.source || seen.has(id)) return;
            seen.set(id, true);
            try { await WebhookController.handleEvent(event); } catch (err) { seen.delete(id); throw err; }
        }));
    } catch (e: any) {
        logger.error({ msg: 'Webhook handling error', error: e.message });
    }

    res.status(200).send('OK');
  }

  private static validateSignature(body: string, signature: string): boolean {
    if (!CHANNEL_SECRET || !signature || !body) return false;
    const hash = crypto.createHmac('sha256', CHANNEL_SECRET).update(body).digest('base64');
    const supplied = Buffer.from(signature);
    return supplied.length === hash.length && crypto.timingSafeEqual(Buffer.from(hash), supplied);
  }

  private static async handleEvent(event: any) {
    const userId = event.source.userId;

    switch (event.type) {
        case 'follow':
            logger.info(`User followed the bot.`);
            // Optional: Send welcome message
            // await LineBotService.pushMessage(userId, "歡迎使用 104 eHR 小幫手！\n請點擊選單開始使用。");
            break;

        case 'unfollow':
            logger.info(`User unfollowed the bot.`);
            // Optional: Mark user as unavailable for notifications in DB
            // await prisma.userBinding.update(...)
            break;

        case 'message':
            if (event.message.type === 'text') {
                const text = event.message.text;
                // Simple Echo or Default Reply
                if (text === 'ID') {
                    await LineBotService.pushMessage(userId, `Your ID: ${userId}`);
                }
                // Ignore other messages to avoid spam
            }
            break;
            
default:
            break;
    }
  }
}
