import { useEffect, useState } from 'react';
import { ActionSheet, Button, Dialog, Toast } from 'antd-mobile';
import { ChevronDown, Laptop, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import axios from 'axios';
import './loginDevices.css';

interface Device {
  id: string;
  current: boolean;
  device: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  newDevice: boolean;
  account?: { id: number; empId: string; companyId: string; internalCompanyId: string };
}
interface Page { sessions: Device[]; page: number; hasMore: boolean }
type Props = { admin: true; onLogoutAll?: never } | { admin?: false; onLogoutAll: () => void };
const reasons = [
  { key: 'unrecognized', text: '發現可疑登入' },
  { key: 'lost', text: '裝置遺失' },
  { key: 'reported', text: '使用者通報' }
];
const stamp = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const time = (value: string) => stamp.format(new Date(value));

export default function LoginDevices({ admin, onLogoutAll }: Props) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [employee, setEmployee] = useState('');
  const [data, setData] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [target, setTarget] = useState<Device>();
  const base = admin ? '/api/usages/sessions' : '/api/sessions';
  const reload = () => setRefresh(n => n + 1);
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setData(undefined);
    setFailed(false);
    axios.get<Page>(base, {
      signal: ctl.signal, timeout: 10000, params: { page, employee: employee || undefined }
    }).then(({ data }) => {
      if (ctl.signal.aborted) return;
      if (page > 1 && !data.sessions.length) setPage(page - 1);
      else setData(data);
    }).catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [base, employee, page, refresh, open]);

  const terminate = async (item: Device, reason?: string) => {
    const account = item.account ? '員編 ' + item.account.empId + ' · 帳號 #' + item.account.id : '我的裝置';
    if (!await Dialog.confirm({
      title: admin ? '強制登出這台裝置？' : '遠端登出這台裝置？',
      content: <div>{account}<br/>{item.device} · {item.id.slice(0, 8)}<br/>
        {time(item.createdAt)} 登入<br/>{reason && <>{reasons.find(r => r.key === reason)?.text}<br/></>}
        將結束此次登入與薪資授權，代理與預約不變。</div>,
      confirmText: admin ? '強制登出' : '確認登出', cancelText: '取消'
    })) return;
    setBusy(true);
    try {
      if (admin) await axios.post(base + '/' + item.id + '/revoke', { reason });
      else await axios.delete(base + '/' + item.id);
      Toast.show('已登出該裝置');
    } catch (error) {
      Toast.show(axios.isAxiosError(error) && error.response?.data?.message || '無法登出，請重新確認登入狀態');
    } finally { setBusy(false); reload(); }
  };

  const all = async () => {
    if (!onLogoutAll || !await Dialog.confirm({
      title: '登出所有裝置？', cancelText: '取消', confirmText: '全部登出',
      content: '包含目前這台裝置。所有登入與薪資授權將立即失效，104 綁定、代理、預約與推播訂閱都會保留。'
    })) return;
    setBusy(true);
    try {
      await axios.post('/api/sessions/logout-all');
      onLogoutAll();
    } catch { Toast.show('無法確認是否已登出，請檢查連線後再試'); }
    finally { setBusy(false); }
  };

  return <section className="login-devices" aria-label={admin ? '管理登入裝置' : '登入裝置'}>
    <div className="ld-head">
      <button className="ld-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ShieldCheck size={20}/>{admin ? '管理登入裝置' : '登入裝置'}
        <ChevronDown size={17} style={{ transform: open ? 'rotate(180deg)' : undefined }}/>
      </button>
      {open && <button className="ld-refresh" onClick={reload} disabled={busy} aria-label="重新整理登入裝置">
        <RefreshCw size={16}/>更新
      </button>}
    </div>
    {open && <>
      {admin && <form onSubmit={e => { e.preventDefault(); setPage(1); setEmployee(query.trim()); reload(); }}>
        <input type="search" value={query} maxLength={256} aria-label="搜尋員編" placeholder="輸入完整員編" onChange={e => setQuery(e.target.value)}/>
        <Button size="small" type="submit" color="primary">搜尋</Button>
        <Button size="small" onClick={() => { setPage(1); setQuery(''); setEmployee(''); }}>全部</Button>
      </form>}
      <p>{admin ? '請核對公司、員編和登入編號。強制登出會留下操作紀錄。'
        : '各瀏覽器分開列出。首次辨識到新裝置時，系統會發送 LINE 警告。'}</p>
      {failed ? <Button size="small" onClick={reload}>讀取失敗，重試</Button>
        : !data ? <p role="status">讀取中…</p>
        : !data.sessions.length ? <p>沒有符合條件的登入裝置</p> :
          data.sessions.map(item => {
            const Icon = /iPhone|iPad|Android/.test(item.device) ? Smartphone : Laptop;
            return <div className="ld-row" key={item.id}>
              {item.account && <div className="ld-account">員編 {item.account.empId} · 帳號 #{item.account.id}
                <br/>公司 {item.account.companyId} / {item.account.internalCompanyId}</div>}
              <div className="ld-line">
                <Icon size={18}/><strong>{item.device}</strong>
                {item.current && <span className="ld-tag">本機</span>}
                {item.newDevice && <span className="ld-tag new">新裝置</span>}
              </div>
              <div className="ld-meta">
                <div>登入　{time(item.createdAt)} · {item.id.slice(0, 8)}<br/>
                  最近連線　{time(item.lastSeenAt)}<br/>到期　{time(item.expiresAt)}</div>
                {!item.current && <Button size="small" color="danger" fill="outline" disabled={busy}
                  onClick={() => admin ? setTarget(item) : void terminate(item)}>
                  {admin ? '強制登出' : '登出'}
                </Button>}
              </div>
            </div>;
          })}
      {data && (page > 1 || data.hasMore) && <div className="ld-nav">
        <Button size="small" disabled={busy || page === 1} onClick={() => setPage(page - 1)}>上一頁</Button>
        第 {page} 頁
        <Button size="small" disabled={busy || !data.hasMore} onClick={() => setPage(page + 1)}>下一頁</Button>
      </div>}
      <p>時間為台北時間。從裝置清單登出不會解除手機推播訂閱。{!admin && '可在「手機推播」另行解除。'}</p>
      {!admin && <Button block color="danger" fill="outline" disabled={busy} onClick={all}>登出所有裝置</Button>}
      {admin && <ActionSheet visible={!!target} actions={reasons} cancelText="取消"
        extra="選擇強制登出的原因" onClose={() => setTarget(undefined)}
        onAction={action => { setTarget(undefined); if (target) void terminate(target, String(action.key)); }}/>}
    </>}
  </section>;
}
