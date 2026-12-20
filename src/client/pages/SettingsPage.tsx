import { Skeleton } from 'antd-mobile';
import MobileSettings from '../components/MobileSettings';
import LoginDevices from '../components/LoginDevices';
import { useEffect, useState } from 'react';
import { Button, NavBar, Toast } from 'antd-mobile';
import { UserRound, MessageCircle, LogOut, Unlink } from 'lucide-react';
import axios from 'axios';
import liff from '@line/liff';

interface Props {
  empId: string; 
  lineUserId: string;
  onBack: () => void;
  onLogout: () => void;
  onLogoutAll: () => void;
}

export default function SettingsPage({ empId, lineUserId, onBack, onLogout, onLogoutAll }: Props) {
  const [info, setInfo] = useState<any>(null);
  const [leaveData, setLeaveData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isFriend, setIsFriend] = useState<boolean | null>(null);
  const [infoFailed, failInfo] = useState(false);
  const [leaveFailed, failLeave] = useState(false);

  useEffect(() => {
    const checkFriendship = async () => {
        if (liff.isInClient()) {
            try {
                const friendship = await liff.getFriendship();
                setIsFriend(friendship.friendFlag);
            } catch (e) { console.error(e); }
        }
    };
    checkFriendship();
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    const config = { params: { lineUserId }, signal: ctl.signal };
    axios.get('/api/check-binding', config).then(({data}) => {
      if (data.success && data.data.isBound) setInfo(data.data);
      else failInfo(true);
    }).catch(() => { if (!ctl.signal.aborted) failInfo(true); });
    axios.get('/api/leave/status', config).then(({data}) => {
      if (data.success && Array.isArray(data.data)) setLeaveData(data.data);
      else failLeave(true);
    }).catch(() => { if (!ctl.signal.aborted) failLeave(true); })
      .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    return () => ctl.abort();
  }, [lineUserId]);

  const logout = async () => {
    const device = localStorage.getItem('pushDevice');
    if (!window.confirm(device ? '登出這台裝置也會移除本機的推播設定，確定登出？' : '確定登出這台裝置？')) return;
    if (device) {
      try { await axios.delete('/api/mobile/device/' + device); }
      catch { Toast.show('伺服器無法移除此裝置，請從其他裝置確認'); }
    }
    try { await axios.post('/api/logout'); } catch { Toast.show('登出失敗，請重新連線'); return; }
    onLogout();
  };
  const unbind = async () => {
    if (!window.confirm('解除綁定將取消全部待執行預約、撤銷代理授權並移除所有推播裝置。確定繼續？')) return;
    try {
      await axios.post('/api/unbind');
      onLogout();
    } catch (error: any) { Toast.show(error.response?.data?.message || '解除綁定失敗'); }
  };

  return (
    <div className="ehr-page">
      <NavBar onBack={onBack}>個人資訊</NavBar>
      <main className="desk">
        <section className="paper profile">
          <div className="account">
            <span className="avatar"><UserRound size={26}/></span>
            <div><strong>{info?.empId || empId}</strong><small>{info?.companyName || info?.companyId}</small></div>
            {info?.isBound && <span className="state-ok">已綁定</span>}
          </div>
          {info?.stats && <div className="metrics" aria-label="個人累積使用次數">
            <div><strong>{info.stats.checkIn}</strong>打卡與補卡</div>
            <div><strong>{info.stats.scheduledTasks}</strong>預約打卡</div>
            <div><strong>{info.stats.audit}</strong>表單簽核</div>
          </div>}
          {infoFailed && <p role="status">帳號資料暫時無法載入</p>}
        </section>
        <h2>假勤餘額</h2>
        <section className="paper balances">
          {loading ? <Skeleton.Paragraph animated lineCount={3}/> : leaveFailed ? <p>暫時無法取得假勤資料</p> :
            !leaveData.length ? <p>目前沒有假勤餘額資料</p> :
            [true, false].map(hasBalance => {
              const group = leaveData.filter(item => Boolean(item.balance?.trim()) === hasBalance);
              if (!group.length) return null;
              return <section key={String(hasBalance)} className="leave-group">
                <h3>{hasBalance ? '剩餘時數' : '未提供餘額'} · {group.length} 項</h3>
                {group.map((item,i) => <article key={i}>
                  <strong>{item.name}</strong>
                  <b>{hasBalance ? item.balance : item.used ? '已休 ' + item.used : '—'}</b>
                  <small>{[item.total && '可休 ' + item.total, hasBalance && item.used && '已休 ' + item.used,
                    item.expiry && '有效至 ' + item.expiry].filter(Boolean).join('　')}</small>
                </article>)}
              </section>;
            })}
        </section>
        <h2>通知</h2>
        <section className="paper folds">
          <MobileSettings />
          <details>
            <summary><MessageCircle/>LINE 官方帳號<small>{isFriend === null ? '查看' : isFriend ? '已加入' : '未加入'}</small></summary>
            <div className="fold-body">
              {isFriend ? '已加入好友，可接收 LINE 通知。' : <>
                <p>{isFriend === null ? '請在 LINE 確認是否已加入好友。' : '請先加入好友，才能收到 LINE 通知。'}</p>
                <Button block onClick={() => {
                  const botId = import.meta.env.VITE_LINE_BOT_ID;
                  if (botId) window.location.href = 'https://line.me/R/ti/p/' + botId;
                  else Toast.show('未設定 Bot ID');
                }}>開啟 LINE 官方帳號</Button>
              </>}
            </div>
          </details>
        </section>
        <h2>帳號與安全</h2>
        <section className="paper folds">
          <LoginDevices onLogoutAll={onLogoutAll} />
          <button className="action-row" onClick={logout}><LogOut/>登出這台裝置</button>
          <details>
            <summary><Unlink/>解除 104 綁定</summary>
            <div className="fold-body">
              <p>解除後將取消所有待執行預約、撤銷代理授權，並移除所有推播裝置。</p>
              <Button block color="danger" fill="outline" onClick={unbind}>解除綁定</Button>
            </div>
          </details>
        </section>
      </main>
    </div>
  );
}
