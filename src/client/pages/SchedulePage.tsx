import { useState, useEffect, useRef } from 'react';
import { NavBar, Tabs, Calendar, List, Button, Switch, Input, Toast, Tag, AutoCenter, InfiniteScroll, Card, Dialog } from 'antd-mobile';
import { AddOutline, UnorderedListOutline, ClockCircleOutline, CloseOutline, DeleteOutline } from 'antd-mobile-icons';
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
          setHistoryCursor(nextCursor);
      } catch (e) {
          if (signal.aborted) return;
          if (cursor !== undefined) throw e;
          Toast.show('載入歷史紀錄失敗');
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
    
    // Validate ranges
    if (checkInEnabled && checkInStart >= checkInEnd) return Toast.show('上班開始時間必須早於結束時間');
    if (checkOutEnabled && checkOutStart >= checkOutEnd) return Toast.show('下班開始時間必須早於結束時間');

    const dates = [...selectedDates].sort();
    const ranges = [checkInEnabled && checkInStart + '–' + checkInEnd, checkOutEnabled && checkOutStart + '–' + checkOutEnd].filter(Boolean);
    const confirmed = await Dialog.confirm({
      title: '確認建立 ' + dates.length * ranges.length + ' 筆預約',
      content: <div style={{ maxHeight: '45vh', overflowY: 'auto' }}>{ranges.join('、')}（台北時間）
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

  const handleCancel = async (taskId: number) => {
      try {
          await axios.post('/api/schedule/cancel', { lineUserId, taskId });
          Toast.show('已取消');
          setPendingTasks(prev => prev.filter(t => t.id !== taskId));
      } catch (e) { Toast.show('取消失敗'); }
  };

  const handleCancelAll = async () => {
      const result = await Dialog.confirm({
          content: '確定要取消所有待執行的預約任務嗎？',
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
    if (!await Dialog.confirm({ content: '將 ' + dayjs(task.scheduledAt).format('MM/DD HH:mm') + ' 標為' + label + '卡？只更新類型，時間不變。' })) return;
    try {
      await axios.post('/api/schedule/classify', { id: task.id, kind });
      setSelectedTask({ ...task, kind });
      setRefresh(value => value + 1);
    } catch (error: any) { Toast.show(error.response?.data?.message || '核對失敗'); }
  };

  const showHistoryDetail = (task: any) => {
      setSelectedTask(task);
  };

  const renderStatus = (status: string) => {
      let color = 'default';
      let text = status;
      switch(status) {
          case 'UNKNOWN': color = 'warning'; text = '結果不明'; break;
          case 'RUNNING': color = 'primary'; text = '執行中'; break;
          case 'PENDING': color = 'primary'; text = '等待中'; break;
          case 'COMPLETED': color = 'success'; text = '已執行'; break;
          case 'FAILED': color = 'danger'; text = '失敗'; break;
          case 'EXPIRED': color = 'default'; text = '過期'; break;
          case 'CANCELLED': color = 'default'; text = '已取消'; break;
      }
      return (
        <div style={{ width: 60, textAlign: 'center' }}>
            <Tag color={color}>{text}</Tag>
        </div>
      );
  };

  return (
    <div className="ehr-page bookings">
      <NavBar onBack={onBack}>預約打卡</NavBar>
      
      <Tabs activeKey={activeTab} onChange={setActiveTab}>
        <Tabs.Tab title='新增預約' key='add' {...({ icon: <AddOutline /> } as any)}>
            <div style={{ padding: 12 }}>
                <List header='1. 選擇日期 (可多選)'>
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
                                    boxShadow: calendarReady && marker ? 'inset 0 -4px ' + marker : undefined,
                                    background: isSelected ? 'var(--adm-color-primary)' : 'transparent',
                                    color: textColor,
                                    width: '32px', height: '32px', 
                                    margin: '0 auto', 
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontWeight: (isNonWorkDay || isException) ? 'bold' : 'normal',
                                    border: isException && !isSelected ? '1px solid #FA8C16' : 'none'
                                }}>
                                    {date.getDate()}
                                </div>
                            );
                        }}
                    />
                    {calendarReady && missingDays.length > 0 && <details style={{ padding: '8px 16px' }}>
                      <summary>本月尚未預約的工作日（{missingDays.length} 天）</summary>
                      <p>{missingDays.map(day => day.date.slice(5)).join('、')}</p>
                    </details>}
                    <div style={{ padding: '8px 16px', color: 'var(--color-text-secondary)' }}>已選 {selectedDates.length} 天 · 橘線 1 筆 · 綠線 2 筆以上 · 藍線已完成 · 紅線需核對</div>
                </List>

                <List header='2. 設定時間範圍'>
                    <List.Item extra={<Switch checked={checkInEnabled} onChange={setCheckInEnabled} />}>
                        上班卡
                    </List.Item>
                    {checkInEnabled && (
                        <List.Item>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Input type='time' value={checkInStart} onChange={setCheckInStart} style={{textAlign:'center'}} />
                                <span>~</span>
                                <Input type='time' value={checkInEnd} onChange={setCheckInEnd} style={{textAlign:'center'}} />
                            </div>
                        </List.Item>
                    )}
                    
                    <List.Item extra={<Switch checked={checkOutEnabled} onChange={setCheckOutEnabled} />}>
                        下班卡
                    </List.Item>
                    {checkOutEnabled && (
                        <List.Item>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Input type='time' value={checkOutStart} onChange={setCheckOutStart} style={{textAlign:'center'}} />
                                <span>~</span>
                                <Input type='time' value={checkOutEnd} onChange={setCheckOutEnd} style={{textAlign:'center'}} />
                            </div>
                        </List.Item>
                    )}
                </List>

                <List header='3. 設定地點 (GPS)'>
                    <div style={{ padding: 12, background: 'var(--color-background)' }}>
                        {location && (
                            <LocationPicker
                                value={location}
                                defaultValue={defaultLoc}
                                onChange={setLocation}
                                onUserPick={() => setIsUnconfiguredFallback(false)}
                            />
                        )}
                        {!location && <AutoCenter>載入地圖中…</AutoCenter>}
                    </div>
                </List>

                <section className="preview">
                    <strong>預約摘要 · {selectedDates.length} 天</strong>
                    {checkInEnabled && <span>上班　{checkInStart} – {checkInEnd}</span>}
                    {checkOutEnabled && <span>下班　{checkOutStart} – {checkOutEnd}</span>}
                    <details><summary>查看日期（台北時間）</summary>{[...selectedDates].sort().join('、') || '請先選日期'}</details>
                </section>
                <div className="submit-bar">
                    <Button block color='primary' size='large' onClick={() => { handleSubmit(); }} loading={loading}>
                        送出預約 ({selectedDates.length * ((checkInEnabled?1:0) + (checkOutEnabled?1:0))} 筆)
                    </Button>
                </div>
            </div>
        </Tabs.Tab>

        <Tabs.Tab title='待執行' key='pending' {...({ icon: <ClockCircleOutline /> } as any)}>
            {pendingTasks.length > 0 && (
                 <div className="booking-tools">
                    <Button color='danger' fill='none' size='small' onClick={handleCancelAll} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                        <DeleteOutline /> 取消全部待執行預約
                    </Button>
                 </div>
            )}
            <List>
                {pendingTasks.map(task => (
                    <List.Item
                        key={task.id}
                        onClick={() => showHistoryDetail(task)}
                        extra={
                            <Button disabled={task.status === 'RUNNING'} size='mini' color='danger' fill='outline' onClick={event => { event.stopPropagation(); void handleCancel(task.id); }}>
                                {task.status === 'RUNNING' ? '執行中' : '取消'}
                            </Button>
                        }
                    >
                        <div className="booking-time">
                            <strong>{dayjs(task.scheduledAt).format('MM/DD　HH:mm:ss')}</strong>
                            <span>
                                {task.lat.toFixed(4)}, {task.lng.toFixed(4)}
                            </span>
                        </div>
                    </List.Item>
                ))}
                {pendingState === 'error' && <Button block onClick={() => setRefresh(value => value + 1)}>載入失敗，點此重試</Button>}
                {pendingState === 'loading' && <AutoCenter>讀取中…</AutoCenter>}
                {pendingState === 'ready' && pendingTasks.length === 0 && !pendingHasMore && <AutoCenter style={{ padding: 20, color: 'var(--color-text-tertiary)' }}>無待執行預約</AutoCenter>}
            </List>
            {pendingCursor !== undefined && <InfiniteScroll loadMore={loadMorePending} hasMore={pendingHasMore} />}
        </Tabs.Tab>

        <Tabs.Tab title='歷史紀錄' key='history' {...({ icon: <UnorderedListOutline /> } as any)}>
            <List>
                {historyTasks.map(task => (
                    <List.Item
                        key={task.id}
                        prefix={renderStatus(task.status)}
                        onClick={() => showHistoryDetail(task)}
                        arrow
                    >
                        <div className="booking-time">
                            <strong>{dayjs(task.scheduledAt).format('MM/DD　HH:mm:ss')}</strong>
                            <span>
                                {task.lat.toFixed(4)}, {task.lng.toFixed(4)}
                            </span>
                        </div>
                    </List.Item>
                ))}
            </List>
            {historyCursor !== undefined && <InfiniteScroll loadMore={loadMoreHistory} hasMore />}
        </Tabs.Tab>
      </Tabs>

      {/* Custom Full Screen Detail Overlay */}
      {selectedTask && (
        <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 1000,
            background: 'var(--color-background)',
            display: 'flex',
            flexDirection: 'column'
        }}>
            <div style={{ 
                padding: '16px', 
                background: 'var(--adm-card-background)', 
                borderBottom: '1px solid rgba(0,0,0,0.05)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                boxShadow: '0 2px 8px rgba(0,0,0,0.02)'
            }}>
                <div style={{ fontSize: 18, fontWeight: 'bold' }}>預約詳情</div>
                <div onClick={() => setSelectedTask(null)} style={{ padding: 4 }}>
                    <CloseOutline fontSize={24} />
                </div>
            </div>
            
            <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
                <Card style={{ borderRadius: 12 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        <div>
                            <div style={{ fontSize: 14, color: 'var(--color-text-secondary)', marginBottom: 4 }}>預約時間</div>
                            <div style={{ fontSize: 18, fontWeight: 'bold' }}>{dayjs(selectedTask.scheduledAt).format('YYYY-MM-DD HH:mm:ss')}</div>
                        </div>
                        
                        <div>
                            <div>任務編號 {selectedTask.id}</div>
                            <div>類型 {selectedTask.kind === 'CHECK_IN' ? '上班' : selectedTask.kind === 'CHECK_OUT' ? '下班' : '舊預約，未分類'}</div>
                            {!selectedTask.kind && ['PENDING','COMPLETED'].includes(selectedTask.status) &&
                              <div>{['CHECK_IN','CHECK_OUT'].map(kind => <Button key={kind} size="small"
                                onClick={() => classify(selectedTask, kind)}>標為{kind === 'CHECK_IN' ? '上班' : '下班'}</Button>)}</div>}
                            {selectedTask.status === 'UNKNOWN' && <div>未收到打卡成功回應，實際結果以 104 出勤紀錄為準。</div>}
                            {selectedTask.actorId && <div>建立者編號 {selectedTask.actorId}</div>}
                            {selectedTask.cancelledBy && <div>取消者編號 {selectedTask.cancelledBy}</div>}
                            <div>建立時間 {dayjs(selectedTask.createdAt).format('YYYY-MM-DD HH:mm:ss')}</div>
                            <div>首次觸發 {selectedTask.firstTriggeredAt ? dayjs(selectedTask.firstTriggeredAt).format('YYYY-MM-DD HH:mm:ss') : '無觸發紀錄'}</div>
                            {selectedTask.attempts?.slice(1).map((at: string, i: number) =>
                              <div key={at}>重試 {i + 1} · {dayjs(at).format('YYYY-MM-DD HH:mm:ss')}</div>)}
                            <div>狀態更新 {dayjs(selectedTask.updatedAt).format('YYYY-MM-DD HH:mm:ss')}</div>
                        </div>

                        <div>
                            <div style={{ fontSize: 14, color: 'var(--color-text-secondary)', marginBottom: 4 }}>狀態</div>
                            <div style={{ display: 'flex' }}>{renderStatus(selectedTask.status)}</div>
                        </div>

                        <div>
                            <div style={{ fontSize: 14, color: 'var(--color-text-secondary)', marginBottom: 4 }}>GPS 座標</div>
                            <div style={{ fontSize: 16 }}>{selectedTask.lat}, {selectedTask.lng}</div>
                        </div>

                        <div>
                            <div style={{ fontSize: 14, color: 'var(--color-text-secondary)', marginBottom: 4 }}>執行結果</div>
                            <div style={{ 
                                background: 'rgba(0,0,0,0.04)', 
                                padding: 12, 
                                borderRadius: 8,
                                color: selectedTask.status === 'FAILED' ? 'var(--adm-color-danger)' : 'var(--color-text)',
                                lineHeight: 1.5
                            }}>
                                {selectedTask.result || '無訊息'}
                            </div>
                        </div>
                    </div>
                </Card>
            </div>
        </div>
      )}
    </div>
  );
}
