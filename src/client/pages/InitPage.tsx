import { Button } from 'antd-mobile';
import FullScreenLoading from '../components/FullScreenLoading';
import { clearSession, showUpgradeNotice } from '../auth';

interface Props {
  debugMsg: string;
}

export default function InitPage({ debugMsg }: Props) {
  if (debugMsg.includes('登出') && showUpgradeNotice()) {
    return <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', background: 'var(--color-background)' }}>
      <section role="status" style={{ maxWidth: 360, margin: 20, padding: 24, borderRadius: 18, background: 'white', lineHeight: 1.7 }}>
        <h1 style={{ fontSize: 21, margin: 0 }}>系統已升級，請重新登入</h1>
        <p style={{ fontSize: 16 }}>為了保護帳號安全，請用原本的 LINE 帳號重新登入一次。</p>
        <p style={{ fontSize: 15, marginBottom: 22 }}><strong>不用重新綁定 104。</strong><br/>原有的代理授權與預約都會保留。</p>
        <Button block color="primary" onClick={() => { clearSession(); window.location.reload(); }}>重新登入</Button>
      </section>
    </main>;
  }
  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-background)' }}>
      {!debugMsg.includes('登出') && !debugMsg.includes('失敗') && !debugMsg.startsWith('Error') &&
        <FullScreenLoading text='系統初始化中...' />}
      <div style={{ 
        position: 'fixed', 
        bottom: 40, zIndex: 10000,
        left: 0, 
        right: 0, 
        textAlign: 'center', 
        padding: 20 
      }}>
        <div style={{ marginBottom: 10, color: 'var(--color-text-tertiary)', fontSize: 12 }}>{debugMsg}</div>
        <Button size='small' color='primary' fill='outline' onClick={() => {
          if (debugMsg.includes('登出')) clearSession();
          window.location.reload();
        }}>
          {debugMsg.includes('登出') ? '重新登入' : '重新整理'}
        </Button>
      </div>
    </div>
  );
}
