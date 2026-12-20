import { useEffect, useState } from 'react';
import { Button, Popup } from 'antd-mobile';
import { BellRing, Download, SlidersHorizontal } from 'lucide-react';
import liff from '@line/liff';

const platforms = ['iPhone / iPad', 'Android', '電腦'];
const installs = [
  '用 Safari 開啟網站，點「分享」→「加入主畫面」。若有「作為網頁 App 打開」，請開啟。再從主畫面的圖示進入。',
  '用 Chrome 開啟網站，點右上角 ⋮，選「加到主畫面」或「安裝應用程式」，再從主畫面開啟。',
  '在 Chrome 或 Edge 開啟網站。若網址列有安裝圖示，可點選安裝，也可以直接使用瀏覽器訂閱。'
];
const dismissed = 'ehr_push_guide_v1';

export default function PushGuide({ navigate }: { navigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => {
    try { return !!(localStorage.getItem(dismissed) || localStorage.getItem('pushDevice')); } catch { return false; }
  });
  const [platform, choose] = useState(() => /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 0 : /Android/.test(navigator.userAgent) ? 1 : 2);
  const inLine = liff.isInClient();
  const installed = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone;
  useEffect(() => {
    if (navigate) return;
    try {
      if (sessionStorage.getItem('ehr_show_push')) {
        sessionStorage.removeItem('ehr_show_push');
        document.getElementById('push-guide')?.scrollIntoView({ block: 'center' });
      }
    } catch {}
  }, [navigate]);
  const dismiss = () => {
    setOpen(false);
    setHidden(true);
    try { localStorage.setItem(dismissed, '1'); } catch {}
  };
  if (navigate && hidden) return null;
  const steps = [
    [Download, '加入主畫面', installed ? '你已從應用程式開啟，可直接進行下一步。' : installs[platform]],
    [BellRing, '訂閱手機推播', '登入後到「個人資訊 → 手機通知」，點「啟用這台裝置」，再選「允許」。若曾拒絕，請先到裝置或瀏覽器設定開啟通知權限。'],
    [SlidersHorizontal, '選擇要收到的通知', '將想收到的項目設成「手機推播」或「雙通道」。可按「測試已綁定裝置」確認收得到通知。']
  ] as const;
  return <div id="push-guide">
    {navigate ? <aside className="push-hint">
      <button onClick={() => setOpen(true)}><BellRing size={18}/>開啟打卡通知教學</button>
      <button onClick={dismiss}>略過</button>
    </aside> : <Button block fill="outline" color="primary" onClick={() => setOpen(true)}>PWA 通知訂閱教學</Button>}
    <Popup visible={open} onMaskClick={() => setOpen(false)} bodyStyle={{ borderRadius: '20px 20px 0 0' }}>
      <section style={{ maxWidth: 520, margin: 'auto', padding: '20px 20px calc(18px + env(safe-area-inset-bottom))', maxHeight: '85dvh', overflowY: 'auto', boxSizing: 'border-box' }}>
        <h2 style={{ margin: '0 0 16px', fontSize: 20 }}>訂閱 PWA 通知</h2>
        <div style={{ display: 'flex', gap: 6 }}>{platforms.map((name, i) =>
          <Button size="small" key={name} aria-pressed={platform === i} color={platform === i ? 'primary' : 'default'} onClick={() => choose(i)}>{name}</Button>)}</div>
        {inLine && <p style={{ background: '#fff2dc', padding: 12 }}>目前在 LINE 內，請先用下方按鈕開啟外部瀏覽器。</p>}
        {steps.map(([Icon, title, body], i) => <div key={title} style={{ margin: '18px 0' }}>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16 }}><Icon size={18}/>{i+1}. {title}</strong>
          <p style={{ margin: '6px 0 0 26px', fontSize: 15, lineHeight: 1.65 }}>{body}</p>
        </div>)}
        <Button block color="primary" onClick={() => {
          if (inLine) { liff.openWindow({url: location.origin + '/#settings', external: true}); return; }
          dismiss();
          if (navigate) {
            try { sessionStorage.setItem('ehr_show_push', '1'); } catch {}
            navigate();
          }
        }}>{inLine ? '用外部瀏覽器開啟' : navigate ? '前往手機通知' : '返回通知設定'}</Button>
        <Button block fill="none" onClick={dismiss}>關閉教學</Button>
      </section>
    </Popup>
  </div>;
}
