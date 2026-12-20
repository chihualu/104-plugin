import { drain } from './services/mobile';
import { AuthService } from './services/auth.service';
import express from 'express';
import helmet from 'helmet';
import bodyParser from 'body-parser';
import path from 'path';
import apiRoutes from './routes/api.routes';
import { errorHandler } from './middleware/error.middleware';
import { requestLogger } from './middleware/logger.middleware';
import { logger } from './utils/logger';
import { SchedulerService } from './services/scheduler.service';
import { LineBotService } from './services/lineBot.service';
import { WebhookController } from './controllers/webhook.controller';

const app = express();
const PORT = Number(process.env.PORT) || 3001;

// Trust Proxy for Rate Limiting
app.set('trust proxy', 1);

// Security Headers (Helmet)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://static.line-scdn.net", "https://*.line.me"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"], // Leaflet CSS
      imgSrc: ["'self'", "data:", "https://*.line-scdn.net", "https://*.openstreetmap.org", "https://cdnjs.cloudflare.com"],
      connectSrc: ["'self'", "https://*.line.me", "https://*.openstreetmap.org", "https://liffsdk.line-scdn.net"], // OpenStreetMap for GPS check
      frameSrc: ["'self'", "https://static.line-scdn.net"], 
    },
  },
}));

// Webhook Route (Must be before global body-parser)
app.post('/callback', 
  express.json({ 
    verify: (req: any, _res, buf) => { req.rawBody = buf.toString(); }
  }), 
  WebhookController.handleWebhook
);

// Middleware

app.use(bodyParser.json({ limit: '100kb' }));
app.use(requestLogger);

// Static Files
const distPath = path.join(__dirname, '../../dist');
app.use(express.static(distPath));

// 健康檢查：給 docker compose healthcheck / Cloudflare Tunnel 用。
// 刻意放在 apiRoutes 之前且不經過 authenticate —— 它不碰資料庫也不碰 104，
// 只回報「這個程序活著且在聽」，不會因為 DB 或 104 暫時異常而讓容器被判定不健康重啟。
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

// API Routes
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (_req.get('X-EHR-Client') !== '1' && !_req.path.startsWith('/internal/')) return res.sendStatus(403);
  if (['cross-site', 'same-site'].includes(_req.get('Sec-Fetch-Site') || '')) return res.sendStatus(403);
  next();
}, apiRoutes);

// SPA Fallback
app.get(/(.*)/, (_req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

// Global Error Handler
app.use(errorHandler);

// Initialize Scheduler
SchedulerService.init();
LineBotService.setToken(process.env.LINE_CHANNEL_ACCESS_TOKEN);
void drain();
setInterval(() => void drain(), 5000).unref();
const cleanupSessions = () => AuthService.cleanupSessions().catch(() => logger.warn('登入工作階段清理失敗'));
void cleanupSessions();
setInterval(cleanupSessions, 5 * 60_000).unref();

app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Server running on http://0.0.0.0:${PORT}`);
});
