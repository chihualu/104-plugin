import { useEffect, useState } from 'react';
import { Button, List, Toast } from 'antd-mobile';
import axios from 'axios';
import dayjs from 'dayjs';
import liff from '@line/liff';
import { BellRing, SlidersHorizontal, Smartphone } from 'lucide-react';
import PushGuide from './PushGuide';

const labels: Record<string, string> = {
  newDevice: '新裝置登入警告',
  created: '建立預約', cancelled: '取消預約', success: '打卡成功', failure: '打卡失敗', missed: '逾時或結果不明', expired: '綁定失效',
  monthly: '每月出勤異常', tomorrow: '明日未預約 · 21:00', audit: '平日待簽核 · 09:00', test: '測試通知'
};
interface Config {
  unread: number;
  key: string | null;
  channels: Record<string,string>;
  devices: {id:number; label:string; updatedAt:string}[];
  history: {body:string; taskId:number|null; readAt:string|null; attempts:number; id:number; event:string; channel:string; outcome:string; createdAt:string}[];
}
export default function MobileSettings() {
  const [showPush] = useState(() => {
    try { return !!sessionStorage.getItem('ehr_show_push'); } catch { return false; }
  });
  const [data, setData] = useState<Config>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const refresh = async () => {
    setFailed(false);
    try { setData((await axios.get('/api/mobile')).data); }
    catch { setFailed(true); }
  };
  useEffect(() => { void refresh(); }, []);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); await refresh(); }
    catch (error: any) { Toast.show(error.response?.data?.message || '操作失敗，請確認通知權限和網路'); }
    finally { setBusy(false); }
  };
  if (failed) return <Button onClick={refresh}>重新讀取通知設定</Button>;
  if (!data) return <div>讀取通知設定中…</div>;
  const subscribe = async () => {
    if (!data.key || await Notification.requestPermission() !== 'granted') {
      return Toast.show('請在手機設定允許通知');
    }
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.active) throw new Error('請重新開啟應用程式');
    const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: data.key });
    const label = /iPhone|iPad|Android/.exec(navigator.userAgent)?.[0] || '瀏覽器';
    const result = await axios.post('/api/mobile/device', { ...sub.toJSON(), label });
    localStorage.setItem('pushDevice', String(result.data.id));
    Toast.show('已啟用手機通知');
  };
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return <>
    <details>
      <summary><BellRing/>通知中心<small>{data.unread ? data.unread + ' 筆未讀' : '全部已讀'}</small></summary>
      <div className="fold-body">
      {!!data.unread && <Button size="small" disabled={busy} onClick={() => run(() => axios.post('/api/mobile/read'))}>全部標為已讀</Button>}
      <p>最近 20 筆通知</p>
      {data.history.map(item => <div key={item.id} style={{ padding: '10px 0', borderTop: '1px solid #ddd' }}>
        <strong>{!item.readAt && '● '}{labels[item.event] || item.event}</strong>
        <div>{item.body}</div>
        {item.taskId && <a href={'/?task=' + item.taskId + '#schedule'}>查看任務 #{item.taskId}</a>}
        <div style={{ fontSize: 13 }}>{dayjs(item.createdAt).format('MM/DD HH:mm')} · {item.channel} · {item.outcome} · {item.attempts} 次</div>
      </div>)}
      </div>
    </details>
    <details open={showPush}>
      <summary><Smartphone/>手機推播<small>{data.devices.length} 台裝置</small></summary>
      <div className="fold-body">
    <PushGuide />
    {liff.isInClient() ? <Button block onClick={() => liff.openWindow({url: location.origin + '/', external:true})}>用瀏覽器開啟安裝頁</Button>
      : <p>iPhone 請用 Safari 分享 → 加入主畫面，再從主畫面開啟。Android 請從瀏覽器選單安裝。</p>}
    {!data.key ? <p>伺服器尚未設定推播金鑰</p> : supported && !liff.isInClient() &&
      <Button block color="primary" disabled={busy} onClick={() => run(subscribe)}>啟用這台裝置</Button>}
    {data.key && !supported && !liff.isInClient() && <p>目前無法啟用推播，請依教學從主畫面開啟，或改用支援通知的瀏覽器。</p>}
    {data.devices.map(d => <List.Item key={d.id} description={dayjs(d.updatedAt).format('YYYY/MM/DD HH:mm')}
      extra={<Button size="small" disabled={busy} onClick={() => run(async () => {
        await axios.delete('/api/mobile/device/' + d.id);
        if (localStorage.getItem('pushDevice') === String(d.id)) {
          localStorage.removeItem('pushDevice');
          await (await navigator.serviceWorker.ready).pushManager.getSubscription().then(s => s?.unsubscribe());
        }
      })}>解除</Button>}>{d.label} {localStorage.getItem('pushDevice') === String(d.id) && '（本機）'}</List.Item>)}
    {!!data.devices.length && <Button block disabled={busy} onClick={() => run(async () => {
      const result = await axios.post('/api/mobile/test');
      Toast.show(result.data.accepted ? '推播服務已受理' : '推播失敗，請查看紀錄');
    })}>測試已綁定裝置</Button>}
      </div>
    </details>
    <details>
      <summary><SlidersHorizontal/>通知偏好</summary>
      <div className="fold-body">
    <p>重要通知在手機推播失敗後會嘗試 LINE 備援。歷程保留 90 天。LINE 額度使用達 80% 後，一般通知保留於站內。</p>
    {Object.entries(data.channels).map(([event, mode]) => <List.Item key={event} extra={
      <select aria-label={labels[event]} value={mode} disabled={busy} onChange={e => {
        const channels = { ...data.channels, [event]: e.target.value };
        void run(() => axios.put('/api/mobile/preferences', channels));
      }}>
        <option disabled={!data.devices.length || !data.key} value="push">手機推播</option><option value="line">LINE</option>
        <option value="both">雙通道</option><option value="off">關閉</option>
      </select>}>{labels[event]}</List.Item>)}
      </div>
    </details>
  </>;
}
