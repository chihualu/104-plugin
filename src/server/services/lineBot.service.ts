import axios from 'axios';

const LINE_API_URL = 'https://api.line.me/v2/bot/message/push';

export class LineBotService {
  private static channelAccessToken: string | undefined;

  static setToken(token: string | undefined) {
    this.channelAccessToken = token;
  }

  static async pushMessage(lineUserId: string, text: string, retryKey?: string): Promise<void> {
    if (!this.channelAccessToken) {
      throw new Error('LINE token missing');
    }

    if (!lineUserId || !text) {
        console.error('Invalid arguments for pushMessage: lineUserId and text are required.');
        return;
    }

    try {
      await axios.post(LINE_API_URL, {
        to: lineUserId,
        messages: [{ type: 'text', text: text }]
      }, {
        timeout: 10000,
        headers: {
          ...(retryKey ? { 'X-Line-Retry-Key': retryKey } : {}),
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.channelAccessToken}`
        }
      });
      console.log('Message pushed successfully');
    } catch (error: any) {
      if (retryKey && error.response?.status === 409 && error.response.headers?.['x-line-accepted-request-id']) return;
      console.error('Message delivery failed', error.response?.status);
      // Optionally re-throw or handle specific errors
      throw error; 
    }
  }
}
