import { useEffect, useState } from 'react';
import { NavBar, Toast, Button, Skeleton } from 'antd-mobile';
import { Bell, Settings, Inbox, CircleAlert, CircleCheck } from 'lucide-react';
import axios from 'axios';
import MobileSettings, { labels } from '../components/MobileSettings';

export function InboxBell({ open }: { open: () => void }) {
  const [count,setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (!document.hidden) axios.get('/api/mobile/unread', { signal: controller.signal })
        .then(({data}) => setCount(data.unread)).catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[]);
  return <button className="bell" aria-label={'通知中心，' + count + ' 筆未讀'} onClick={open}>
    <Bell size={22}/>{count > 0 && <b>{count > 99 ? '99+' : count}</b>}
  </button>;
}

type Notice = { id:number; taskId:number|null; readAt:string|null; createdAt:string; event:string; body:string; channel:string; outcome:string; attempts:number };
const tabs = { all:'全部', unread:'未讀', punch:'打卡', system:'系統' };
const date = new Intl.DateTimeFormat('zh-TW',{ timeZone:'Asia/Taipei',year:'numeric',month:'numeric',day:'numeric' });
const time = new Intl.DateTimeFormat('zh-TW',{ timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23' });
const day = (item:Notice) => date.format(new Date(item.createdAt));

export default function InboxPage({onBack}:{onBack:()=>void}) {
  const [settings,setSettings] = useState(false);
  const [filter,setFilter] = useState('all');
  const [items,setItems] = useState<Notice[]>([]);
  const [more,setMore] = useState(false);
  const [unread,setUnread] = useState(0);
  const [busy,setBusy] = useState(true);
  const [failed,setFailed] = useState(false);
  async function load(before?:number, signal?:AbortSignal) {
    setBusy(true);
    setFailed(false);
    try {
      const {data} = await axios.get('/api/mobile/inbox',{params:{filter,before},signal});
      if (signal?.aborted) return;
      setItems(old => before ? old.concat(data.items) : data.items);
      setMore(data.more);
      setUnread(data.unread);
    } catch { if (!signal?.aborted) setFailed(true); }
    finally { if (!signal?.aborted) setBusy(false); }
  }
  useEffect(() => {
    if (settings) return;
    const ctl = new AbortController();
    setItems([]);
    setMore(false);
    void load(undefined,ctl.signal);
    return () => ctl.abort();
  },[filter,settings]);
  async function read(id?:number) {
    setBusy(true);
    try {
      await axios.post('/api/mobile/read', id ? {id} : {});
      setItems(old => old.flatMap(item => id && id !== item.id ? [item] :
        filter === 'unread' ? [] : [{...item,readAt:item.readAt || new Date().toISOString()}]));
      setUnread(n => id ? Math.max(0,n-1) : 0);
      if (filter === 'unread' && (!id || items.length === 1)) await load();
    } catch { Toast.show('無法更新已讀，請重試'); }
    finally { setBusy(false); }
  }
  return <div className="ehr-page">
    <NavBar onBack={settings ? () => setSettings(false) : onBack}
      right={!settings && <button className="gear" aria-label="通知設定" disabled={busy} onClick={() => setSettings(true)}><Settings size={21}/></button>}>
      {settings ? '通知設定' : '通知中心'}
    </NavBar>
    <main className="desk inbox">
      {settings ? <section className="paper folds"><MobileSettings/></section> : <>
        <div className="inbox-head"><small>最近 30 天 · {unread} 筆未讀</small>
          <button disabled={!unread || busy || failed} onClick={() => read()}>全部已讀</button>
        </div>
        <nav aria-label="通知分類">{Object.entries(tabs).map(([key,label]) =>
          <button key={key} aria-pressed={key===filter} disabled={busy} onClick={() => setFilter(key)}>{label}</button>)}</nav>
        {!items.length && (busy ? <Skeleton.Paragraph animated lineCount={4}/> :
          !failed && <div className="empty"><Inbox/><p>{filter === 'unread' ? '所有通知都已讀' : '最近 30 天沒有這類通知'}</p></div>)}
        {items.map((item,i) => {
          const stamp = new Date(item.createdAt);
          const alert = ['failure','expired','missed','newDevice'].includes(item.event);
          const Icon = alert ? CircleAlert : item.event === 'success' ? CircleCheck : Bell;
          return <section key={item.id}>
            {(!i || day(item)!==day(items[i-1])) && <h2>{day(item)===date.format(Date.now()) ? '今天' :
              day(item)===date.format(Date.now()-86400000) ? '昨天' : day(item)}</h2>}
            <article className={'paper notice' + (item.readAt ? '' : ' fresh')}>
              <header><Icon size={19} color={alert ? '#b44737' : '#306555'}/><strong>{labels[item.event] || item.event}</strong>
                <small>{time.format(stamp)}</small></header>
              <p>{item.body}</p>
              <small>{item.channel === 'push' ? '手機推播' : item.channel === 'line' ? 'LINE' : '站內'} · {item.outcome}{item.attempts > 0 && ' · ' + item.attempts + ' 次'}</small>
              <footer>
                {item.taskId && <a href={'/?task='+item.taskId+'#schedule'}>查看任務 #{item.taskId}</a>}
                {!item.readAt && <button disabled={busy} onClick={() => read(item.id)}>標為已讀</button>}
              </footer>
            </article>
          </section>;
        })}
        {(failed || more) && <Button block loading={busy} onClick={() => load(items[items.length-1]?.id)}>{failed ? '載入失敗，點此重試' : '載入更多'}</Button>}
      </>}
    </main>
  </div>;
}
