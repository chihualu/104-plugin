import BookingDetail from '../components/BookingDetail';
import { useState, useEffect, useRef } from 'react';
import { NavBar, Tabs, Calendar, Button, Switch, Toast, Skeleton, InfiniteScroll, Dialog } from 'antd-mobile';
import { ArrowDownLeft, ArrowUpRight, CalendarClock, Trash2, X } from 'lucide-react';
import BookingList, { taipeiTime } from '../components/BookingList';
import type { Booking } from '../components/BookingDetail';
import './schedule.css';
import axios from 'axios';
import LocationPicker from '../components/LocationPicker';
import dayjs from 'dayjs';

interface Props {
  lineUserId: string;
  onBack: () => void;
}

export default function SchedulePage({ lineUserId, onBack }: Props) {
  const [focusId] = useState(() => Number(new URLSearchParams(window.location.search).get('task')));
  const [activeTab, setActiveTab] = useState(focusId ? 'history' : 'add');
  const [pendingState, setPendingState] = useState<'loading'|'ready'|'error'>('loading');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!focusId) return;
    const request = new AbortController();
    axios.get('/api/schedule/list', { params: { lineUserId, taskId: focusId }, signal: request.signal })
      .then(res => {
        const task = res.data.data.tasks[0];
        if (task) setSelectedTask(task);
        else Toast.show('找不到此預約');
      }).catch(() => { if (!request.signal.aborted) Toast.show('無法讀取任務'); });
    return () => request.abort();
  }, [focusId, lineUserId]);
  
  const [pendingTasks, setPendingTasks] = useState<any[]>([]);
  const [pendingHasMore, setPendingHasMore] = useState(true);
  const [pendingCursor, setPendingCursor] = useState<number | undefined>(undefined);
  const pendingRequest = useRef<AbortController | null>(null);

  const [historyState,setHistoryState] = useState<'loading'|'ready'|'error'>('loading');
  const [historyTasks, setHistoryTasks] = useState<any[]>([]);
  const [defaultLoc, setDefaultLoc] = useState<any>(null);
  const [isUnconfiguredFallback, setIsUnconfiguredFallback] = useState(false);
  
  // History Pagination
  const [historyCursor, setHistoryCursor] = useState<number | undefined>(undefined);
  const historyRequest = useRef<AbortController | null>(null);

  // Form State
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [checkInEnabled, setCheckInEnabled] = useState(true);
  const [checkOutEnabled, setCheckOutEnabled] = useState(true);
  
  const [checkInStart, setCheckInStart] = useState('08:40');
  const [checkInEnd, setCheckInEnd] = useState('08:50');
  
  const [checkOutStart, setCheckOutStart] = useState('17:55');
  const [checkOutEnd, setCheckOutEnd] = useState('18:05');
  
  const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedTask, setSelectedTask] = useState<any>(null);
  const [calendarMonth, setCalendarMonth] = useState(dayjs().format('YYYY-MM'));
  const [calendarStatus, setCalendarStatus] = useState<Record<string,string>>({});
  const [calendarReady, setCalendarReady] = useState(false);
  const [booked, setBooked] = useState<string[]>([]);
  useEffect(() => {
    if (activeTab !== 'add') return;
    const request = new AbortController();
    setCalendarReady(false);
    axios.get('/api/schedule/list', { params: { lineUserId, calendar: 1 }, signal: request.signal })
      .then(res => {
        if (request.signal.aborted) return;
        const dates: string[] = [];
        const colors: Record<string,string> = {};
        for (const task of res.data.data) {
          const date = new Date(Date.parse(task.scheduledAt) + 28800000).toISOString().slice(0,10);
          if (['PENDING','RUNNING'].includes(task.status)) dates.push(date);
          if (task.status === 'COMPLETED' && !colors[date]) colors[date] = '#4474ae';
          if (['UNKNOWN','EXPIRED','FAILED'].includes(task.status)) colors[date] = '#be4646';
        }
        setCalendarStatus(colors);
        setBooked(dates);
        setCalendarReady(true);
      })
      .catch(() => { if (!request.signal.aborted) Toast.show('無法讀取已預約日期'); });
    return () => request.abort();
  }, [activeTab, lineUserId]);
  const [attendanceData, setAttendanceData] = useState<any[]>([]);

  useEffect(() => {
    if (activeTab === 'pending') {
        const request = new AbortController();
        pendingRequest.current = request;
        setPendingState('loading');
        setPendingTasks([]);
        setPendingCursor(undefined);
        setPendingHasMore(false);
        void loadPendingPage(request.signal);
        return () => {
          request.abort();
          pendingRequest.current = null;
        };
    } else if (activeTab === 'history') {
        const request = new AbortController();
        historyRequest.current = request;
        setHistoryState('loading');
        setHistoryTasks([]);
        setHistoryCursor(undefined);
        void loadHistoryPage(request.signal);
        return () => {
          request.abort();
          historyRequest.current = null;
        };
    }
  }, [activeTab, refresh, lineUserId]);

  useEffect(() => {
    const request = new AbortController();
    void loadPendingPage(request.signal, undefined, true);
    fetchAttendance(dayjs());
    return () => request.abort();
  }, []);

  const fetchAttendance = async (date: dayjs.Dayjs) => {
    try {
      const res = await axios.get(`/api/personal/attendance?lineUserId=${lineUserId}&year=${date.year()}&month=${date.month() + 1}`);
      if (res.data.success) {
        setAttendanceData(res.data.data);
      }
    } catch (e) { console.error('Fetch attendance failed', e); }
  };

  const loadMorePending = async () => {
    const request = pendingRequest.current;
    if (request && pendingCursor !== undefined) {
      await loadPendingPage(request.signal, pendingCursor);
    }
  };

  const loadPendingPage = async (signal: AbortSignal, cursor?: number, locationOnly = false) => {
    try {
      const res = await axios.get('/api/schedule/list', {
        params: { lineUserId, status: 'PENDING', limit: locationOnly ? 1 : 15, cursor },
        signal,
      });
      if (signal.aborted) return;
      if (res.data.success) {
        if (locationOnly) {
            const fallback = { lat: 25.033964, lng: 121.564468 }; // Taipei 101
            const hasDefault = !!res.data.data.defaultLocation;
            const targetLoc = res.data.data.defaultLocation || fallback;
            setDefaultLoc(targetLoc);
            setLocation(targetLoc);
            // 無公司預設、退回 Taipei 101 → 標記未設定，送出前要求明確確認，避免誤打卡
            setIsUnconfiguredFallback(!hasDefault);
          return;
        }
        setPendingState('ready');
        const newTasks = res.data.data.tasks;
        setPendingTasks(prev => cursor === undefined ? newTasks : [...prev, ...newTasks]);
        setPendingCursor(res.data.data.nextCursor);
        setPendingHasMore(!!res.data.data.nextCursor);
      } else {
        if (!locationOnly) setPendingState('error');
      }
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      if (cursor !== undefined) throw e;
      if (!locationOnly) setPendingState('error');
    }
  };

  const loadMoreHistory = async () => {
      const request = historyRequest.current;
      if (request && historyCursor !== undefined) {
          await loadHistoryPage(request.signal, historyCursor);
      }
  };

  const loadHistoryPage = async (signal: AbortSignal, cursor?: number) => {
      try {
          const res = await axios.get('/api/schedule/list', {
              params: { lineUserId, status: 'HISTORY', limit: 15, cursor },
              signal,
          });
          if (signal.aborted) return;
          if (!res.data.success) throw new Error('載入歷史紀錄失敗');
          const { tasks, nextCursor } = res.data.data;
          setHistoryTasks(prev => cursor === undefined ? tasks : [...prev, ...tasks]);
          setHistoryState('ready');
          setHistoryCursor(nextCursor);
      } catch (e) {
          if (signal.aborted) return;
          if (cursor !== undefined) throw e;
          setHistoryState('error');
      }
  };

  const missingDays = attendanceData.filter(day => day.isWorkDay && day.date?.startsWith(calendarMonth)
    && day.date > new Date(Date.now() + 28800000).toISOString().slice(0, 10) && !booked.includes(day.date));

  const toggleDate = (date: Date | null) => {
    if (!date) return;
    const d = dayjs(date).format('YYYY-MM-DD');
    setSelectedDates(prev => {
        if (prev.includes(d)) {
            return prev.filter(i => i !== d);
        }
        return [...prev, d];
    });
  };

  const handleSubmit = async () => {
    if (selectedDates.length === 0) return Toast.show('請選擇日期');
    if (!checkInEnabled && !checkOutEnabled) return Toast.show('請至少選擇一種打卡類型');
    if (!location) return Toast.show('請設定 GPS 座標');

    if (isUnconfiguredFallback) {
        const ok = await Dialog.confirm({
            content: '您尚未設定打卡地點，目前為預設位置（台北101）。建議先在地圖上選擇實際打卡地點。確定要以預設位置送出預約嗎？',
            confirmText: '確定使用',
            cancelText: '返回選擇',
        });
        if (!ok) return;
    }
    
    if (ranges.some(r => r.enabled && (!r.start || !r.end))) return Toast.show('請填寫完整時段');
    if (checkInEnabled && checkInStart >= checkInEnd) return Toast.show('上班開始時間必須早於結束時間');
    if (checkOutEnabled && checkOutStart >= checkOutEnd) return Toast.show('下班開始時間必須早於結束時間');

    const dates = [...selectedDates].sort();
    const chosen = ranges.filter(r => r.enabled).map(r => r.label + ' ' + r.start + '–' + r.end);
    const confirmed = await Dialog.confirm({
      title: '確認建立 ' + dates.length * chosen.length + ' 筆預約',
      content: <div style={{ maxHeight: '45vh', overflowY: 'auto' }}>{chosen.join('、')}（台北時間）
        {dates.map(date => <div key={date}>{date}</div>)}</div>,
    });
    if (!confirmed) return;
    setLoading(true);
    const schedules = [];

    for (const dateStr of selectedDates) {
        if (checkInEnabled) {
            schedules.push({
                type: 'CHECK_IN',
                date: dateStr,
                timeRange: [checkInStart, checkInEnd],
                lat: location.lat,
                lng: location.lng
            });
        }
        if (checkOutEnabled) {
            schedules.push({
                type: 'CHECK_OUT',
                date: dateStr,
                timeRange: [checkOutStart, checkOutEnd],
                lat: location.lat,
                lng: location.lng
            });
        }
    }

    try {
        const res = await axios.post('/api/schedule/create', { lineUserId, schedules });
        if (res.data.success) {
            Toast.show({ icon: 'success', content: '已建立 ' + res.data.created + ' 筆預約' });
            setSelectedDates([]); // Clear selection
            setActiveTab('pending');
        }
    } catch (err: any) {
        Toast.show({ icon: 'fail', content: err.response?.data?.message || '預約失敗' });
    } finally {
        setLoading(false);
    }
  };

  const handleCancel = async (task: Booking) => {
      const taskId = task.id;
      if (!await Dialog.confirm({ title:'取消這筆預約？', content:taipeiTime(task.scheduledAt) + '（台北時間）', confirmText:'確認取消', cancelText:'保留預約' })) return;
      try {
          await axios.post('/api/schedule/cancel', { lineUserId, taskId });
          Toast.show('已取消');
          setPendingTasks(prev => prev.filter(t => t.id !== taskId));
      } catch (e) { Toast.show('取消失敗'); }
  };

  const handleCancelAll = async () => {
      const result = await Dialog.confirm({
          title: '取消全部待執行預約？', content: '包含尚未載入的預約。執行中的任務仍會完成。', confirmText: '全部取消', cancelText: '保留預約',
      });
      if (result) {
          try {
              await axios.post('/api/schedule/cancel-all', { lineUserId });
              Toast.show('已取消等待中的預約，執行中的任務仍會完成');
              setRefresh(value => value + 1);
          } catch (e) { Toast.show('取消失敗'); }
      }
  };

  const classify = async (task: any, kind: string) => {
    const label = kind === 'CHECK_IN' ? '上班' : '下班';
    if (!await Dialog.confirm({ content: '將 ' + taipeiTime(task.scheduledAt).slice(5,16) + ' 標為' + label + '卡？只更新類型，時間不變。' })) return;
    try {
      await axios.post('/api/schedule/classify', { id: task.id, kind });
      setSelectedTask({ ...task, kind });
      setRefresh(value => value + 1);
    } catch (error: any) { Toast.show(error.response?.data?.message || '核對失敗'); }
  };

  const showHistoryDetail = (task: any) => {
      setSelectedTask(task);
  };

  const ranges = [
    {label:'上班',enabled:checkInEnabled,toggle:setCheckInEnabled,start:checkInStart,end:checkInEnd,setStart:setCheckInStart,setEnd:setCheckInEnd,Icon:ArrowDownLeft},
    {label:'下班',enabled:checkOutEnabled,toggle:setCheckOutEnabled,start:checkOutStart,end:checkOutEnd,setStart:setCheckOutStart,setEnd:setCheckOutEnd,Icon:ArrowUpRight}
  ];
  const total = selectedDates.length * ranges.filter(r => r.enabled).length;

  return (
    <div className="ehr-page bookings">
      <NavBar onBack={onBack}>預約打卡</NavBar>
      
      <Tabs activeKey={activeTab} onChange={setActiveTab}>
        <Tabs.Tab title="新增預約" key="add">
            <div className="desk booking-form">
                <h2>選擇日期 <small>可多選 · 已選 {selectedDates.length} 天</small></h2>
                <section className="paper booking-calendar">
                    <Calendar
                        selectionMode='single'
                        value={null}
                        onChange={toggleDate}
                        onPageChange={(year, month) => {
                            setCalendarMonth(dayjs(`${year}-${month}-01`).format('YYYY-MM'));
                            fetchAttendance(dayjs(`${year}-${month}-01`));
                        }}
                        renderDate={date => {
                            const d = dayjs(date).format('YYYY-MM-DD');
                            const isSelected = selectedDates.includes(d);
                            const att = attendanceData.find(a => a.date === d);
                            const count = booked.filter(date => date === d).length;
                            const marker = count ? (count === 1 ? '#d99028' : '#478369') : calendarStatus[d];
                            const isNonWorkDay = att && !att.isWorkDay;
                            const isException = att && att.exceptionName;

                            let textColor = 'inherit';
                            if (isSelected) textColor = '#fff';
                            else if (isException) textColor = '#FA8C16'; // Orange for Exception
                            else if (isNonWorkDay) textColor = '#FF4D4F'; // Red for Holiday

                            return (
                                <div style={{ 
                                    borderRadius: '50%',
                                    position: 'relative',
                                    background: isSelected ? 'var(--adm-color-primary)' : 'transparent',
                                    color: textColor,
                                    width: '32px', height: '32px', 
                                    margin: '0 auto', 
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontWeight: (isNonWorkDay || isException) ? 'bold' : 'normal',
                                    border: isException && !isSelected ? '1px solid #FA8C16' : 'none'
                                }}>
                                    {date.getDate()}
                                    {calendarReady && marker && <i className="schedule-mark" style={{background:marker}}/>}
                                </div>
                            );
                        }}
                    />
                    <div className="calendar-key">
                      <span>1 筆</span><span>2 筆以上</span><span>已完成</span><span>需核對</span>
                    </div>
                    {calendarReady && missingDays.length > 0 && <details className="missing-days">
                      <summary>本月尚未預約的工作日 · {missingDays.length} 天</summary>
                      <p>{missingDays.map(day => day.date.slice(5)).join('、')}</p>
                    </details>}
                </section>
                {selectedDates.length > 0 && <div className="date-chips">
                  {[...selectedDates].sort().map(day => <button key={day} aria-label={'移除 ' + day}
                    onClick={() => setSelectedDates(prev => prev.filter(d => d !== day))}>
                    {day.slice(5).replace('-', '/')} <X size={13}/></button>)}
                  <button onClick={() => setSelectedDates([])}>清除日期</button>
                </div>}

                <h2>打卡時段 <small>台北時間 · 每個時段隨機打卡一次</small></h2>
                <section className="paper booking-ranges">
                  {ranges.map(({label,enabled,toggle,start,end,setStart,setEnd,Icon}) =>
                    <div key={label}>
                      <header><Icon size={18}/><strong>{label}</strong>
                        <Switch checked={enabled} onChange={toggle} aria-label={label}/>
                      </header>
                      {enabled && <div className="booking-hours">
                        <input type="time" aria-label={label+'開始'} value={start} onChange={e => setStart(e.target.value)}/>
                        <span>至</span>
                        <input type="time" aria-label={label+'結束'} value={end} onChange={e => setEnd(e.target.value)}/>
                      </div>}
                    </div>)}
                </section>

                <h2>打卡位置</h2>
                <section className="paper booking-location">
                  {location ? <LocationPicker value={location} defaultValue={defaultLoc}
                      onChange={setLocation} onUserPick={() => setIsUnconfiguredFallback(false)} />
                    : <div className="empty">載入地圖中…</div>}
                </section>
                <div className="submit-bar booking-submit">
                  <div aria-live="polite"><strong>已選 {selectedDates.length} 天</strong>
                    <small>{ranges.filter(r => r.enabled).map(r => r.label).join('、') || '請選打卡時段'}</small>
                  </div>
                  <Button color="primary" onClick={() => { void handleSubmit(); }} loading={loading} disabled={!total || !location}>
                    確認預約 · {total} 筆
                  </Button>
                </div>
            </div>
        </Tabs.Tab>
        <Tabs.Tab title="待執行" key="pending">
          <div className="desk booking-feed">
            {pendingTasks.length > 0 && <div className="booking-toolbar">
              <small>已載入 {pendingTasks.length} 筆 · 台北時間</small>
              <button onClick={handleCancelAll} disabled={!pendingTasks.some(t => t.status === 'PENDING')}>
                <Trash2 size={15}/> 取消全部
              </button>
            </div>}
            <BookingList tasks={pendingTasks} open={showHistoryDetail} cancel={handleCancel}/>
            {pendingState === 'error' && <Button block onClick={() => setRefresh(value => value + 1)}>載入失敗，點此重試</Button>}
            {pendingState === 'loading' && <Skeleton.Paragraph animated lineCount={4}/>}
            {pendingState === 'ready' && !pendingTasks.length && !pendingHasMore && <div className="empty">
              <CalendarClock/><p>目前沒有待執行的預約</p>
              <Button onClick={() => setActiveTab('add')}>新增預約</Button>
            </div>}
            {pendingCursor !== undefined && <InfiniteScroll loadMore={loadMorePending} hasMore={pendingHasMore} />}
          </div>
        </Tabs.Tab>
        <Tabs.Tab title="歷史紀錄" key="history">
          <div className="desk booking-feed">
            {historyState === 'loading' && <Skeleton.Paragraph animated lineCount={4}/>}
            {historyState === 'error' && <Button block onClick={() => setRefresh(value => value + 1)}>載入失敗，點此重試</Button>}
            {historyState === 'ready' && !historyTasks.length && <div className="empty">目前沒有歷史紀錄</div>}
            {!!historyTasks.length && <small>依更新時間排序 · 顯示預約時間（台北）</small>}
            <BookingList tasks={historyTasks} open={showHistoryDetail}/>
            {historyCursor !== undefined && <InfiniteScroll loadMore={loadMoreHistory} hasMore />}
          </div>
        </Tabs.Tab>
      </Tabs>

      {selectedTask && <BookingDetail task={selectedTask}
        close={() => setSelectedTask(null)}
        classify={kind => classify(selectedTask, kind)} />}
    </div>
  );
}
