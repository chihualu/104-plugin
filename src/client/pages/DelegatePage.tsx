import { useEffect, useState } from 'react';
import { NavBar, Button, Toast, Dialog } from 'antd-mobile';
import { UserRound, UsersRound } from 'lucide-react';
import axios from 'axios';

interface Props {
  onBack: () => void;
  onEnterProxy: (target: { lineUserId: string; empId: string }) => void;
}

export default function DelegatePage({ onBack, onEnterProxy }: Props) {
  const labels: Record<string, string> = { checkin: '打卡與補卡', attendance: '出勤與假勤', audit: '查閱與簽核', schedule: '預約與取消' };
  const [scopes, setScopes] = useState<string[]>([]);
  const [days, setDays] = useState(30);
  const [saving, setSaving] = useState(false);
  const [giving,setGiving] = useState(false);
  const [loading,setLoading] = useState(true);
  const [failed,setFailed] = useState(false);
  const [actingFor, setActingFor] = useState<any[]>([]);
  const [granted, setGranted] = useState<any[]>([]);
  const [empIdInput, setEmpIdInput] = useState('');

  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [r1, r2] = await Promise.all([
        axios.get('/api/delegation/acting-for'),
        axios.get('/api/delegation/granted'),
      ]);
      if (r1.data.success) setActingFor(r1.data.data || []);
      if (r2.data.success) setGranted(r2.data.data || []);
    } catch (e) {
      setFailed(true);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const onGrant = async () => {
    const empId = empIdInput.trim();
    if (!empId) { Toast.show('請輸入員編'); return; }
    if (saving || !scopes.length) return;
    setSaving(true);
    try {
      const replace = granted.some(g => g.granteeEmpId === empId);
      const all = scopes.length === 4;
      const confirmed = await Dialog.confirm({
        title: replace ? '確認替換既有授權' : '確認代理授權',
        content: `員編 ${empId} 將獲得${all ? '全部四項權限' : '以下權限'}，有效 ${days} 天。\n${scopes.map(s => labels[s]).join('、')}`,
        confirmText: all ? '授予全部四項' : '確認授權'
      });
      if (!confirmed) return;
      const res = await axios.post('/api/delegation/grant', {
        granteeEmpId: empId, scopes, confirmAllScopes: all,
        expiresAt: new Date(Date.now() + days * 86400000).toISOString()
      });
      if (res.data.success) {
        Toast.show({ icon: 'success', content: '授權成功' });
        setEmpIdInput('');
        setScopes([]);
        setDays(30);
        load();
      }
    } catch (e: any) {
      Toast.show(e.response?.data?.message || '授權失敗');
    } finally { setSaving(false); }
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
    <div className="ehr-page">
      <NavBar onBack={onBack}>代理設定</NavBar>
      <main className="desk">
        <div className="switcher">
          <button aria-pressed={!giving} onClick={() => setGiving(false)}>我可代理的人 · {actingFor.length}</button>
          <button aria-pressed={giving} onClick={() => setGiving(true)}>我的代理人 · {granted.length}</button>
        </div>
        <p className="hint">{giving ? '授權已綁定的同公司同事，替你處理指定事項。' : '只可操作同事授權的項目。薪資與個人設定仍屬於你本人。'}</p>
        {loading ? <p role="status">讀取代理名單中…</p> : failed ? <Button block onClick={load}>載入失敗，重新讀取</Button> : <>
          {(giving ? granted : actingFor).map(row => {
            const id = giving ? row.granteeEmpId : row.granterEmpId;
            return <section key={giving ? row.granteeLineUserId : row.granterLineUserId} className="paper person">
              <div className="account">
                <span className="avatar"><UserRound/></span>
                <div><strong>{id}</strong><small>{row.expiresAt ? '有效至 ' + new Date(row.expiresAt).toLocaleDateString('zh-TW') : '不限期'}</small></div>
                {giving ? <Button size="small" fill="outline" color="danger" onClick={() => onRevoke(row.granteeLineUserId,id)}>撤銷</Button>
                  : <Button size="small" color="primary" onClick={() => onEnterProxy({lineUserId:row.granterLineUserId,empId:id})}>開始代理</Button>}
              </div>
              <div className="scope-tags">{row.scopes.map((key:string) => <span key={key}>{labels[key]}</span>)}</div>
            </section>;
          })}
          {!(giving ? granted : actingFor).length && <section className="paper no-people">
            <UsersRound size={32}/><strong>{giving ? '尚未指定代理人' : '目前沒有可代理的同事'}</strong>
            {!giving && <button onClick={() => setGiving(true)}>設定我的代理人 →</button>}
          </section>}
          {giving && <>
            {granted.some(g => !g.expiresAt) && <p className="hint">既有不限期授權仍有效。可重新授權並指定期限。</p>}
            <h2>新增或更新授權</h2>
            <section className="paper grant">
              <label>同事員編<input placeholder="輸入完整員編" value={empIdInput} onChange={e=>setEmpIdInput(e.target.value)} /></label>
              <fieldset><legend>代理權限</legend>
                <div>{Object.entries(labels).map(([key,text]) => <label key={key}>
                  <input type="checkbox" checked={scopes.includes(key)} onChange={e=>setScopes(e.target.checked ? [...scopes,key] : scopes.filter(v=>v!==key))}/>{text}
                </label>)}</div>
              </fieldset>
              <label>有效期限<select value={days} onChange={e=>setDays(Number(e.target.value))}>{[1,7,30,90,365].map(d=><option key={d} value={d}>{d} 天</option>)}</select></label>
              <p className="hint">再次授權會替換原權限。撤銷或到期後，已建立的預約仍會執行，請另行取消。</p>
              <Button block color="primary" loading={saving} disabled={!empIdInput.trim() || !scopes.length || saving} onClick={onGrant}>確認授權內容</Button>
            </section>
          </>}
        </>}
      </main>
    </div>
  );
}
