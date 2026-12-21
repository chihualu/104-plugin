import { useEffect, useState } from 'react';
import { NavBar } from 'antd-mobile';
import { Activity, BellRing } from 'lucide-react';
import axios from 'axios';
import LoginDevices from '../components/LoginDevices';

interface Props {
  onBack: () => void;
}

export default function AdminPage({ onBack }: Props) {
  const [monitor, setMonitor] = useState<{
    lastScan: string | null; queued: number; used: number; limit: number; forecast: number;
    devices: number; accepted: number; failed: number; pushUsers: number; lineUsers: number;
    pending: number; overdue: number; today: Record<string, number>;
    calls: { total: number; averageMs: number; errors: number }
  }>();
  const [stats, setStats] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [failed,setFailed] = useState(false);
  const [monitorFailed,setMonitorFailed] = useState(false);

  useEffect(() => {
    axios.get('/api/usages/monitor').then(res => setMonitor(res.data)).catch(() => setMonitorFailed(true));
    axios.get('/api/usages/stats')
      .then(res => {
        if (res.data.success) {
          setStats(res.data.data);
        } else setFailed(true);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  const sum = (key: string) => stats.reduce((n, s) => n + (s[key] || 0), 0);
  const quota = monitor && monitor.limit > 0 && monitor.used != null
    ? Math.round(monitor.used / monitor.limit * 100) : null;
  return (
    <div className="ehr-page">
      <NavBar onBack={onBack}>使用統計</NavBar>
      <main className="desk">
        <section className="stats-head">
          <div>累積使用量</div>
          {loading ? <p>讀取中…</p> : failed ? <p>暫時無法取得使用量</p> : <>
            <strong>{sum('userCount')} 位使用者</strong>　{stats.length} 家公司
            <div className="metrics">
              <div><strong>{sum('scheduleTotal').toLocaleString()}</strong>預約打卡</div>
              <div><strong>{sum('checkInTotal').toLocaleString()}</strong>打卡與補卡</div>
              <div><strong>{sum('auditTotal').toLocaleString()}</strong>表單簽核</div>
            </div>
          </>}
        </section>
        <h2>今日排程</h2>
        {monitor ? <>
          <section className="paper monitor">
            <div className="metrics">
              {[['COMPLETED','完成'],['FAILED','失敗'],['UNKNOWN','待核對'],['EXPIRED','逾期']].map(([key,label]) =>
                <div key={key}><strong className={monitor.today[key] && key !== 'COMPLETED' ? 'alert' : ''}>{monitor.today[key] || 0}</strong>{label}</div>)}
            </div>
            <p>全部待執行 <b>{monitor.pending}</b> 筆　<span className={monitor.overdue ? 'alert':''}>延遲逾 10 分鐘 {monitor.overdue} 筆</span></p>
            <small>最後掃描　{monitor.lastScan ? new Date(monitor.lastScan).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}) : '尚未完成'}</small>
          </section>
          <h2>通知與服務</h2>
          <section className="paper folds">
            <div className="quota">
              <strong>LINE 本月用量</strong><span>{monitor.used ?? '未知'} ／ {monitor.limit ?? '未知'}</span>
              {quota !== null && <progress aria-label="LINE 用量" max={100} value={quota}/>}
              <small>本月剩餘預約若全數成功，預計再用 {monitor.forecast} 則</small>
              {quota !== null && monitor.used + monitor.forecast > monitor.limit && <b className="alert">預估超出額度</b>}
              {quota !== null && monitor.used >= monitor.limit * 0.8 && <b className="alert">額度剩餘 20% 以下</b>}
            </div>
            <details><summary><BellRing/>通知狀態<small>排隊中 {monitor.queued} 筆</small></summary>
              <div className="fold-body">已訂閱 {monitor.devices} 台裝置<br/>近 24 小時受理 {monitor.accepted} 筆、失敗 {monitor.failed} 筆<br/>近 24 小時手機推播 {monitor.pushUsers} 人、LINE {monitor.lineUsers} 人</div>
            </details>
            <details><summary><Activity/>104 連線<small>平均 {monitor.calls.averageMs} ms</small></summary>
              <div className="fold-body">最近 {monitor.calls.total} 次請求中，連線或 HTTP 錯誤共 {monitor.calls.errors} 次。</div>
            </details>
          </section>
        </> : <p role="status">{monitorFailed ? '暫時無法取得監測資料' : '讀取中…'}</p>}
        {!!stats.length && <>
          <h2>各公司累積使用量</h2>
          <section className="paper folds">
            {stats.map((s,i)=><details key={i}>
              <summary>{s.companyName}<small>{s.userCount} 人</small></summary>
              <div className="metrics">
                <div><strong>{s.scheduleTotal || 0}</strong>預約打卡</div>
                <div><strong>{s.checkInTotal || 0}</strong>打卡與補卡</div>
                <div><strong>{s.auditTotal || 0}</strong>表單簽核</div>
              </div>
            </details>)}
          </section>
        </>}
        <h2>安全管理</h2>
        <section className="paper folds"><LoginDevices admin /></section>
      </main>
    </div>
  );
}
