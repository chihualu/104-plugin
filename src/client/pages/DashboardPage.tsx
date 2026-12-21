import { InboxBell } from './InboxPage';
import { version as appVersion } from '../../../package.json';
import { useEffect, useState } from 'react';
import { CalendarDays, CalendarClock, MapPin, FilePenLine, ClipboardCheck, Wallet, Users, ChartColumn, UserRoundCog, UserRound, ChevronRight } from 'lucide-react';
import PushGuide from '../components/PushGuide';
import axios from 'axios';

import logo from '../assets/logo.svg';

interface Props {
  admin: boolean;
  empId: string;
  lineUserId: string;
  onNavigate: (page: 'CHECK_IN' | 'INBOX' | 'AUDIT' | 'SETTINGS' | 'BINDING' | 'USAGES' | 'SALARY' | 'CHECK_IN_NOW' | 'TEAM_ATTENDANCE' | 'SCHEDULE' | 'DELEGATE') => void;
}

function TodayCounts() {
  const [counts, setCounts] = useState<{ pending: number; completed: number } | null>(null);

  useEffect(() => {
    let request: AbortController | undefined;
    const refresh = async () => {
      if (document.hidden) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const res = await axios.get('/api/schedule/today-counts', {
          signal: controller.signal, timeout: 10000
        });
        if (!controller.signal.aborted) setCounts(res.data.success ? res.data.data : null);
      } catch {
        if (!controller.signal.aborted) setCounts(null);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return <>
    <div className="day-date"><CalendarDays size={16}/>{new Date().toLocaleDateString('zh-TW',{timeZone:'Asia/Taipei',month:'long',day:'numeric',weekday:'long'})}<span>全體</span></div>
    <div className="day-counts">
    <div>今日待打卡<strong>{counts?.pending ?? '—'}</strong></div>
    <div>今日已打卡<strong>{counts?.completed ?? '—'}</strong></div>
    </div>
  </>;
}

const primary = [['CHECK_IN_NOW','即時打卡',MapPin],['SCHEDULE','預約打卡',CalendarClock],['CHECK_IN','補打卡',FilePenLine]] as const;
const menu = [
  ['AUDIT','表單簽核',ClipboardCheck], ['SALARY','薪資查詢',Wallet], ['TEAM_ATTENDANCE','部屬出勤',Users],
  ['DELEGATE','代理設定',UserRoundCog], ['SETTINGS','個人資訊',UserRound], ['USAGES','使用統計',ChartColumn]
] as const;

export default function DashboardPage({ admin, empId, lineUserId, onNavigate }: Props) {
  const [auditCount, setAuditCount] = useState(0);

  useEffect(() => {
    // Check for pending audits on mount
    if (lineUserId) {
        axios.get('/api/audit/list?lineUserId=' + lineUserId)
        .then(res => {
            if (res.data.success) {
            setAuditCount(res.data.data.length);
            }
        })
        .catch(() => {});
    }
  }, [lineUserId]);
  return (
    <main className="desk home">
      <header className="home-bar">
        <img src={logo} alt="104 eHR 助手" />
        <InboxBell open={() => onNavigate('INBOX')} />
        <button className="identity" onClick={() => onNavigate('SETTINGS')} aria-label={'個人資訊 ' + empId}><UserRound size={16}/>{empId}</button>
      </header>
      <section className="day-card" aria-label="全體今日打卡">
        <div className="day-scene">

          <TodayCounts />
        </div>
        <div className="punch-actions">
          {primary.map(([id,title,Icon]) => <button key={id} onClick={() => onNavigate(id)}>
            <span><Icon size={24}/></span>{title}
          </button>)}
        </div>
      </section>
      <h2>常用功能</h2>
      <nav className="paper menu" aria-label="常用功能">
        {menu.map(([id,title,Icon]) => id === 'USAGES' && !admin ? null :
          <button key={id} onClick={() => onNavigate(id)}>
            <span className="glyph"><Icon size={20}/></span>{title}
            {id === 'AUDIT' && auditCount > 0 && <b className="unread">{auditCount}</b>}
            <ChevronRight className="arrow" size={17}/>
          </button>)}
      </nav>
      <PushGuide navigate={() => onNavigate('SETTINGS')} />
      <footer>104 eHR 助手 · v{appVersion}</footer>
    </main>
  );
}
