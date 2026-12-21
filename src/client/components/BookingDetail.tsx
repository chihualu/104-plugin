import BookingMap from './BookingMap';
import { Button, NavBar, Popup } from 'antd-mobile';
import { ArrowDownLeft, ArrowUpRight, CalendarClock } from 'lucide-react';
import './bookingDetail.css';

export const states: Record<string, [string,string,string]> = {
  PENDING: ['待執行','waiting','等待排程觸發。'],
  RUNNING: ['執行中','waiting','尚未收到最終結果。'],
  COMPLETED: ['已執行','done','已完成執行，沒有其他回覆。'],
  FAILED: ['執行失敗','failed','未提供失敗原因，請核對 104 出勤紀錄。'],
  UNKNOWN: ['結果不明','warning','未收到打卡成功回應，請以 104 出勤紀錄為準。'],
  EXPIRED: ['已過期','warning','已超過預約執行期限。'],
  CANCELLED: ['已取消','closed','這筆預約已取消。'],
};

export interface Booking {
  id: number;
  kind?: string | null;
  status: string;
  scheduledAt: string;
  createdAt: string;
  updatedAt: string;
  firstTriggeredAt?: string | null;
  attempts?: string[];
  result?: string | null;
  lat: number;
  lng: number;
  actorId?: number | null;
  cancelledBy?: number | null;
}

const taipei = new Intl.DateTimeFormat('zh-TW',{
  timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
});

function stamp(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '未提供';
  return taipei.format(new Date(value));
}

export default function BookingDetail({task, close, classify}: {
  task: Booking;
  close: () => void;
  classify: (kind: string) => void;
}) {
  const [status,tone,note] = states[task.status] ?? [task.status,'closed','未提供執行結果。'];
  const incoming = task.kind === 'CHECK_IN';
  const outgoing = task.kind === 'CHECK_OUT';
  const Icon = incoming ? ArrowDownLeft : outgoing ? ArrowUpRight : CalendarClock;
  const [day,time] = stamp(task.scheduledAt).split(' ');
  const first = task.firstTriggeredAt || task.attempts?.[0];
  const events = [
    ['建立預約',stamp(task.createdAt)],
    ['首次觸發',first ? stamp(first) : '無觸發紀錄'],
    ...(task.attempts || []).slice(1).map((at,i) => ['重試 ' + (i+1),stamp(at)]),
    ['狀態更新',stamp(task.updatedAt)]
  ];
  return <Popup visible position="right" bodyStyle={{width:'100%'}} onClose={close}>
    <div className="ehr-page booking-detail" role="dialog" aria-modal="true" aria-label="預約詳情"
      onKeyDown={event => { if (event.key === 'Escape') close(); }}>
      <NavBar onBack={close} back="返回">預約詳情</NavBar>
      <div className="booking-scroll">
        <main className="desk">
          <section className={'paper booking-summary ' + tone}>
            <header>
              <Icon size={19} aria-hidden/>
              <strong>{incoming ? '上班打卡' : outgoing ? '下班打卡' : '舊預約 · 未分類'}</strong>
              <b>{status}</b>
            </header>
            <small>預約時間 · {day}（台北）</small>
            <time dateTime={task.scheduledAt}>{time || '—'}</time>
            <div className="booking-result">
              <strong>{task.status === 'FAILED' ? '失敗原因' : '執行結果'}</strong>
              {(!task.result || task.status === 'UNKNOWN') && <p>{note}</p>}
              {task.result && <p>{task.result}</p>}
            </div>
            {!task.kind && ['PENDING','COMPLETED'].includes(task.status) &&
              <div className="booking-kind">
                <Button onClick={() => classify('CHECK_IN')}>標為上班</Button>
                <Button onClick={() => classify('CHECK_OUT')}>標為下班</Button>
              </div>}
          </section>
          <h2>打卡位置</h2>
          <BookingMap key={task.id} lat={task.lat} lng={task.lng} />
          <h2>執行紀錄</h2>
          <ol className="paper booking-events">
            {events.map(([name,value]) => <li key={name} className={name === '首次觸發' && first ? 'trigger' : ''}>
              <span>{name}</span><b>{value}</b>
            </li>)}
          </ol>
          <h2>預約資料</h2>
          <dl className="paper booking-meta">
            <div><dt>任務編號</dt><dd>#{task.id}</dd></div>
            {task.actorId != null && <div><dt>建立者編號</dt><dd>#{task.actorId}</dd></div>}
            {task.cancelledBy != null && <div><dt>取消者編號</dt><dd>#{task.cancelledBy}</dd></div>}
          </dl>
        </main>
      </div>
    </div>
  </Popup>;
}
