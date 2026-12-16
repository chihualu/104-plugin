import { useEffect, useState } from 'react';
import { NavBar, List, Button, Input, Toast, Card, Dialog, Empty } from 'antd-mobile';
import axios from 'axios';

interface Props {
  onBack: () => void;
  onEnterProxy: (target: { lineUserId: string; empId: string }) => void;
}

export default function DelegatePage({ onBack, onEnterProxy }: Props) {
  const labels: Record<string, string> = { checkin: '打卡與補卡', attendance: '出勤與假勤', audit: '查閱與簽核', schedule: '預約與取消' };
  const [scopes, setScopes] = useState<string[]>([]);
  const [days, setDays] = useState(30);
  const describe = (row: any) => row.scopes.map((s: string) => labels[s]).join('、') + (row.expiresAt ? ' 至 ' + new Date(row.expiresAt).toLocaleDateString() : '（不限期）');
  const [actingFor, setActingFor] = useState<any[]>([]);
  const [granted, setGranted] = useState<any[]>([]);
  const [empIdInput, setEmpIdInput] = useState('');

  const load = async () => {
    try {
      const [r1, r2] = await Promise.all([
        axios.get('/api/delegation/acting-for'),
        axios.get('/api/delegation/granted'),
      ]);
      if (r1.data.success) setActingFor(r1.data.data || []);
      if (r2.data.success) setGranted(r2.data.data || []);
    } catch (e) {
      Toast.show('載入失敗');
    }
  };

  useEffect(() => { load(); }, []);

  const onGrant = async () => {
    const empId = empIdInput.trim();
    if (!empId) return Toast.show('請輸入員編');
    try {
      const res = await axios.post('/api/delegation/grant', { granteeEmpId: empId, scopes, expiresAt: new Date(Date.now() + days * 86400000).toISOString() });
      if (res.data.success) {
        Toast.show({ icon: 'success', content: '授權成功' });
        setEmpIdInput('');
        load();
      }
    } catch (e: any) {
      Toast.show(e.response?.data?.message || '授權失敗');
    }
  };

  const onRevoke = async (granteeLineUserId: string, empId: string) => {
    const ok = await Dialog.confirm({ content: `確定撤銷對 ${empId} 的代理授權？` });
    if (!ok) return;
    try {
      const res = await axios.post('/api/delegation/revoke', { granteeLineUserId });
      if (res.data.success) {
        Toast.show('已撤銷');
        load();
      }
    } catch (e: any) {
      Toast.show(e.response?.data?.message || '撤銷失敗');
    }
  };

  return (
    <div style={{ background: 'var(--color-background)', minHeight: '100vh' }}>
      <NavBar onBack={onBack}>代理設定</NavBar>
      <div style={{ padding: 12 }}>
        {/* 區塊一：以他人身分操作 */}
        <Card title='以他人身分操作' style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
            以下同事已授權你代理。僅能使用列出的權限（薪資與個人設定仍為你本人）。
          </div>
          {actingFor.length === 0 ? (
            <Empty description='目前沒有人授權你代理' />
          ) : (
            <List>
              {actingFor.map((a) => (
                <List.Item
                  key={a.granterLineUserId}
                  extra={
                    <Button size='small' color='primary' onClick={() => onEnterProxy({ lineUserId: a.granterLineUserId, empId: a.granterEmpId })}>
                      代理
                    </Button>
                  }
                >
                  {a.granterEmpId} · {describe(a)} <span style={{ fontSize: 12, color: '#999' }}>{a.granterCompanyId}</span>
                </List.Item>
              ))}
            </List>
          )}
        </Card>

        {/* 區塊二：授權他人代理我 */}
        <Card title='授權他人代理我'>
          {Object.entries(labels).map(([key, text]) => <label key={key} style={{display:'block',padding:'6px'}}>
            <input type="checkbox" checked={scopes.includes(key)} onChange={e => setScopes(e.target.checked ? [...scopes,key] : scopes.filter(v => v !== key))}/> {text}
          </label>)}
          有效期限 <select value={days} onChange={e => setDays(Number(e.target.value))}>{[1,7,30,90,365].map(d => <option key={d} value={d}>{d} 天</option>)}</select>
          <p>再次授權會替換原權限。撤銷或到期後，已建立的預約仍會執行，請另行取消。</p>
          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
            輸入同公司同事的員編，授權對方代理你的帳號（薪資不開放）。對方需已綁定本系統。
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <Input placeholder='同事員編' value={empIdInput} onChange={setEmpIdInput} />
            <Button color='primary' disabled={!scopes.length} onClick={() => { onGrant(); }}>授權</Button>
          </div>
          {granted.length === 0 ? (
            <Empty description='尚未授權任何人' />
          ) : (
            <List>
              {granted.map((g) => (
                <List.Item
                  key={g.granteeLineUserId}
                  extra={
                    <Button size='small' color='danger' fill='outline' onClick={() => onRevoke(g.granteeLineUserId, g.granteeEmpId)}>
                      撤銷
                    </Button>
                  }
                >
                  {g.granteeEmpId} · {describe(g)}
                </List.Item>
              ))}
            </List>
          )}
        </Card>
      </div>
    </div>
  );
}
