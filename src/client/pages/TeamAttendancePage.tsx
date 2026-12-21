import { groupAttendance, onlyOvertime, type AttendanceRecord } from '../teamAttendance';
import { useState, useMemo } from 'react';
import { NavBar, Button, Picker, Toast } from 'antd-mobile';
import { SendOutline } from 'antd-mobile-icons';
import axios from 'axios';
import liff from '@line/liff';
import FullScreenLoading from '../components/FullScreenLoading';

interface Props {
  lineUserId: string;
  onBack: () => void;
}


interface TeamData {
  leaves: AttendanceRecord[];
  punches: AttendanceRecord[];
}

export default function TeamAttendancePage({ lineUserId, onBack }: Props) {
  const now = new Date();
  const [pickerVisible, setPickerVisible] = useState(false);
  const [selectedValue, setSelectedValue] = useState<(string | null)[]>([
    now.getFullYear().toString(),
    (now.getMonth() + 1).toString()
  ]);
  
  const [data, setData] = useState<TeamData>({ leaves: [], punches: [] });
  const [person,setPerson] = useState('');
  const [showOvertime,setShowOvertime] = useState(false);
  const [leaveTab,setLeaveTab] = useState(false);
  const [queried,setQueried] = useState(false);
  const overtime = data.punches.filter(onlyOvertime).length;
  const punches = data.punches.filter(row => showOvertime || !onlyOvertime(row));
  const groups = groupAttendance(leaveTab ? data.leaves : punches);
  const visible = groups.filter(group => !person || group.id === person);
  const total = visible.reduce((sum,group) => sum + group.records.length,0);
  const [loading, setLoading] = useState(false);

  const pickerColumns = useMemo(() => {
    const years = ['2024', '2025', '2026', '2027'];
    const months = Array.from({ length: 12 }, (_, i) => (i + 1).toString());
    return [
      years.map(y => ({ label: `${y}年`, value: y })),
      months.map(m => ({ label: `${m}月`, value: m })),
    ];
  }, []);

  const onQuery = async () => {
    if (!selectedValue[0] || !selectedValue[1]) return;
    setQueried(false);
    setLoading(true);
    
    try {
      const year = selectedValue[0];
      const month = selectedValue[1];
      const res = await axios.get(`/api/team/attendance?lineUserId=${lineUserId}&year=${year}&month=${month}`);
      
      if (!res.data.success) { Toast.show('查詢失敗'); return; }
      setQueried(true);
      setPerson('');
      setData(res.data.data);
    } catch (err: any) {
      console.error(err);
      Toast.show(err.response?.data?.message || '查詢失敗');
    } finally {
      setLoading(false);
    }
  };

  const onShare = async () => {
    if (leaveTab || !total) return;
    const items = visible.slice(0, 10).map(({name, records}) => ({
        type: 'box',
        layout: 'horizontal',
        contents: [
            { type: 'text', text: name, size: 'sm', color: '#555555', flex: 0 },
            { type: 'text', text: `${records.length} 筆`, size: 'sm', color: '#111111', align: 'end', weight: 'bold' }
        ]
    }));

    const liffId = import.meta.env.VITE_LIFF_ID;
    // 防呆：liffId 缺失時退回官網，避免產生 .../undefined 的不合法 URI 讓整張 Flex 被拒
    const shareUrl = liffId ? `https://liff.line.me/${liffId}#check_in` : 'https://line.me';

    const flexContent: any = {
        type: 'bubble',
        header: {
            type: 'box',
            layout: 'vertical',
            contents: [
                { type: 'text', text: '📅 團隊出勤異常提醒', weight: 'bold', color: '#ffffff', size: 'lg' },
                { type: 'text', text: `${selectedValue[0]}年${selectedValue[1]}月 統計`, size: 'xs', color: '#ffffffcc' }
            ],
            backgroundColor: '#8D6E63'
        },
        body: {
            type: 'box',
            layout: 'vertical',
            contents: [
                { type: 'text', text: (showOvertime ? '含超時出勤' : '不含僅超時紀錄') + '，請核對下列出勤紀錄。', size: 'xs', color: '#888888', margin: 'md', wrap: true },
                { type: 'separator', margin: 'md' },
                {
                    type: 'box',
                    layout: 'vertical',
                    margin: 'md',
                    spacing: 'sm',
                    contents: items.length > 0 ? items : [{ type: 'text', text: '暫無異常' }]
                },
                { type: 'text', text: visible.length > 10 ? '僅顯示前 10 人' : ' ', size: 'xxs', color: '#aaaaaa', margin: 'xs', align: 'center' }
            ]
        },
        footer: {
            type: 'box',
            layout: 'vertical',
            contents: [
                {
                    type: 'button',
                    action: {
                        type: 'uri',
                        label: '立即前往 104 補打卡',
                        uri: shareUrl
                    },
                    style: 'primary',
                    color: '#6F4E37'
                }
            ]
        }
    };


    try {
        if (!liff.isApiAvailable('shareTargetPicker')) {
            // 多半是在 LINE App 外（外部瀏覽器/桌面）開啟，或非 LIFF 環境
            Toast.show('此環境不支援分享，請在手機 LINE App 內開啟');
            return;
        }
        const res = await liff.shareTargetPicker([
            {
                type: 'flex',
                altText: '【出勤提醒】團隊異常統計',
                contents: flexContent
            }
        ]);
        if (res) {
            Toast.show('分享成功');
        } else {
            // res 為 null：使用者自行關閉了選擇視窗
            Toast.show('已取消分享');
        }
    } catch (e: any) {
        // 暴露真正的錯誤訊息（缺 chat_message.write scope、Flex 格式錯誤等都會在此顯示）
        console.error('shareTargetPicker error:', e);
        Toast.show(`分享失敗：${e?.message || e}`);
    }
  };

  return (
    <div className="ehr-page">
      <NavBar onBack={onBack}>部屬出勤</NavBar>
      <main className="desk team">
        <div className="team-month">
          <Button onClick={() => setPickerVisible(true)} disabled={loading}>
            {selectedValue[0]} 年 {selectedValue[1]} 月 ▾
          </Button>
          <Button color="primary" onClick={onQuery} loading={loading}>查詢</Button>
        </div>
        <Picker columns={pickerColumns} visible={pickerVisible} onClose={() => setPickerVisible(false)}
          value={selectedValue} onConfirm={v => {
            if (v.join('-') !== selectedValue.join('-')) {
              setData({leaves:[],punches:[]});
              setQueried(false);
              setPerson('');
            }
            setSelectedValue(v as (string | null)[]);
          }} />
        <FullScreenLoading visible={loading} text="查詢出勤中…" />
        {!queried && !loading && <div className="empty">選擇月份後，按「查詢」查看出勤與請假紀錄。</div>}
        {queried && !loading && <>
          <nav className="team-tabs" aria-label="出勤分類">
            <button aria-pressed={!leaveTab} onClick={() => { setLeaveTab(false); setPerson(''); }}>
              打卡異常 <b>{punches.length}</b>
            </button>
            <button aria-pressed={leaveTab} onClick={() => { setLeaveTab(true); setPerson(''); }}>
              請假紀錄 <b>{data.leaves.length}</b>
            </button>
          </nav>
          {!leaveTab && <div className="team-switch">
            <label htmlFor="show-overtime">顯示超時出勤
              <small>僅超時 {overtime} 筆 · 其他異常照常顯示</small>
            </label>
            <input id="show-overtime" role="switch" type="checkbox" checked={showOvertime}
              onChange={e => { setShowOvertime(e.target.checked);
                if (!e.target.checked && person && !visible.some(g => g.records.some(r => !onlyOvertime(r)))) setPerson(''); }} />
          </div>}
          {groups.length > 0 && <select className="team-person" aria-label="篩選人員"
            value={person} onChange={e => setPerson(e.target.value)}>
            <option value="">全部人員（{groups.length} 人）</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name} · {g.dept}（{g.records.length} 筆）</option>)}
          </select>}
          <div className="team-summary">
            <strong aria-live="polite">{visible.length} 人 · {total} 筆</strong>
            {!leaveTab && total > 0 && <button onClick={onShare}><SendOutline /> 分享{visible.length > 10 ? '前 10 人' : '篩選結果'}</button>}
          </div>
          {!visible.length && <div className="empty">{leaveTab ? '本月無請假紀錄' :
            overtime && !showOvertime ? '只有超時出勤，開啟上方開關即可查看。' : '本月無打卡異常'}</div>}
          {visible.map(group => <article className="paper team-card" key={group.id}>
            <header><strong>{group.name}</strong><small>{group.dept}</small><b>{group.records.length} 筆</b></header>
            {group.records.map((row,i) => <div key={i}>
              <time dateTime={row.date}>{row.date.slice(5).replace('-', '/')}</time>
              <span className={leaveTab ? 'leave' : onlyOvertime(row) ? 'overtime' : 'exception'}>{row.info || '未提供明細'}</span>
            </div>)}
          </article>)}
        </>}
      </main>
    </div>
  );
}
