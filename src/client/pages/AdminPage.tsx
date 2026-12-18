import { useEffect, useState } from 'react';
import { NavBar, Card, Grid, Tag, AutoCenter } from 'antd-mobile';
import { LoopOutline } from 'antd-mobile-icons';
import axios from 'axios';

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

  useEffect(() => {
    axios.get('/api/usages/monitor').then(res => setMonitor(res.data)).catch(() => setMonitor(undefined));
    axios.get('/api/usages/stats')
      .then(res => {
        if (res.data.success) {
          setStats(res.data.data);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  return (
    <div style={{ background: 'var(--color-background)', minHeight: '100vh' }}>
      <NavBar onBack={onBack}>使用統計 (公司維度)</NavBar>
      
      {loading ? (
        <AutoCenter style={{ marginTop: 50 }}>
          <LoopOutline fontSize={32} {...({ spin: true } as any)} />
        </AutoCenter>
      ) : (
        <div style={{ padding: 12 }}>
          <div style={{ marginBottom: 12, color: 'var(--color-text-secondary)', fontSize: 14 }}>共 {stats.length} 家公司</div>
          {monitor && <Card title="通知與排程" style={{ marginBottom: 16 }}>
            <p>排程最後掃描 {monitor.lastScan ? new Date(monitor.lastScan).toLocaleString('zh-TW') : '尚未完成'} · 通知佇列 {monitor.queued} 筆</p>
            <p>今日完成 {monitor.today.COMPLETED || 0} · 失敗 {monitor.today.FAILED || 0} · 待核對 {monitor.today.UNKNOWN || 0} · 逾期 {monitor.today.EXPIRED || 0}</p>
            <p>104 最近 {monitor.calls.total} 次請求 · 平均 {monitor.calls.averageMs} ms · 連線或 HTTP 錯誤 {monitor.calls.errors} 次</p>
            <p>LINE 用量 {monitor.used ?? '未知'} / {monitor.limit ?? '未知'}</p>
            <p>本月剩餘預約若全數成功，預估再用 {monitor.forecast} 則 LINE</p>
            {monitor.used + monitor.forecast > monitor.limit && <Tag color="danger">預估超出額度</Tag>}
            {monitor.used >= monitor.limit * 0.8 && <Tag color="danger">LINE 額度剩餘 20% 以下</Tag>}
            <p>已訂閱 {monitor.devices} 台 · 近 24 小時受理 {monitor.accepted} 筆、失敗 {monitor.failed} 筆</p>
            <p>近 24 小時手機推播 {monitor.pushUsers} 人 · LINE {monitor.lineUsers} 人</p>
            <p>待執行 {monitor.pending} 筆 · 延遲超過 10 分鐘 {monitor.overdue} 筆</p>
          </Card>}
          {stats.map((s, idx) => (
            <Card key={idx} style={{ marginBottom: 16, borderRadius: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <div style={{ fontWeight: 'bold', fontSize: 18 }}>{s.companyName}</div>
                <Tag color='default' fill='outline'>{s.userCount} 位使用者</Tag>
              </div>

              <Grid columns={3} gap={8}>
                <Grid.Item>
                  <div style={{ background: 'rgba(111, 78, 55, 0.1)', padding: '12px 4px', borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ color: 'var(--color-primary)', fontSize: 24, fontWeight: 'bold', fontFamily: 'monospace' }}>
                      {s.scheduleTotal || 0}
                    </div>
                    <div style={{ color: 'var(--color-primary)', fontSize: 12, marginTop: 4 }}>預約打卡</div>
                  </div>
                </Grid.Item>
                <Grid.Item>
                  <div style={{ background: 'rgba(143, 188, 143, 0.2)', padding: '12px 4px', borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ color: 'var(--color-secondary)', fontSize: 24, fontWeight: 'bold', fontFamily: 'monospace' }}>
                      {s.checkInTotal || 0}
                    </div>
                    <div style={{ color: 'var(--color-secondary)', fontSize: 12, marginTop: 4 }}>手動補卡</div>
                  </div>
                </Grid.Item>
                <Grid.Item>
                  <div style={{ background: 'rgba(255, 77, 79, 0.1)', padding: '12px 4px', borderRadius: 8, textAlign: 'center' }}>
                    <div style={{ color: 'var(--adm-color-danger)', fontSize: 24, fontWeight: 'bold', fontFamily: 'monospace' }}>
                      {s.auditTotal || 0}
                    </div>
                    <div style={{ color: 'var(--adm-color-danger)', fontSize: 12, marginTop: 4 }}>表單簽核</div>
                  </div>
                </Grid.Item>
              </Grid>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
