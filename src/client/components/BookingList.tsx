import { ArrowDownLeft, ArrowUpRight, CalendarClock, ChevronRight } from 'lucide-react';
import { states, type Booking } from './BookingDetail';

export function taipeiTime(value: string) {
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0,19).replace('T',' ');
}

function dateLabel(day: string) {
  const today = taipeiTime(new Date().toISOString()).slice(0,10);
  const weekday = '日一二三四五六'[new Date(day).getUTCDay()];
  const date = day.slice(day.slice(0,4) === today.slice(0,4) ? 5 : 0).replace(/-/g, '/');
  return (day === today ? '今天 · ' : '') + date + '（週' + weekday + '）';
}

interface Props {
  tasks: Booking[];
  open: (task: Booking) => void;
  cancel?: (task: Booking) => void;
}

export default function BookingList({tasks,open,cancel}: Props) {
  // Pending pages are sorted by schedule time, history pages by last update.
  const groups = new Map<string,Booking[]>();
  for (const task of tasks) {
    const day = taipeiTime(cancel ? task.scheduledAt : task.updatedAt).slice(0,10);
    if (!groups.has(day)) groups.set(day,[]);
    groups.get(day)!.push(task);
  }
  return <>{Array.from(groups,([day,group]) => (
    <section key={day}>
      <h2>{dateLabel(day)}{!cancel && ' 更新'}</h2>
      <div className="paper booking-rows">
        {group.map(task => {
          const [status,tone] = states[task.status] || [task.status,'closed'];
          const incoming = task.kind === 'CHECK_IN';
          const outgoing = task.kind === 'CHECK_OUT';
          const Icon = incoming ? ArrowDownLeft : outgoing ? ArrowUpRight : CalendarClock;
          const scheduled = taipeiTime(task.scheduledAt);
          const issue = tone === 'failed' || tone === 'warning';
          return <div className={'booking-row ' + tone} key={task.id}>
            <button className="booking-open" onClick={() => open(task)}>
              <span className={'booking-icon' + (outgoing ? ' outgoing' : '')}><Icon size={19}/></span>
              <span className="booking-description">
                <small>{incoming ? '上班' : outgoing ? '下班' : '未分類'}{!cancel && ' · ' + scheduled.slice(0,10).replace(/-/g, '/')}</small>
                <strong>{scheduled.slice(11)}</strong>
                {issue && <small className="booking-issue">{task.status === 'UNKNOWN' ? '請至 104 核對' : task.result || '查看詳情'}</small>}
              </span>
              {(!cancel || task.status !== 'PENDING') && <span className="booking-state">{status}</span>}
              <ChevronRight size={16} aria-hidden/>
            </button>
            {cancel && task.status === 'PENDING' && <button className="booking-cancel"
              aria-label={'取消 ' + scheduled + ' 的預約'} onClick={() => cancel(task)}>取消</button>}
          </div>;
        })}
      </div>
    </section>
  ))}</>;
}
