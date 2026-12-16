import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: isDev
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
        },
      }
    : undefined,
  redact: {
    paths: ['error', 'err', 'stack', 'cookies', 'token', 'data', 'headers', 'payload', 'req.headers.authorization', 'req.body.password', 'req.query.lineUserId', 'lineUserId', 'empId', 'password'],
    censor: '***',
  },
});
