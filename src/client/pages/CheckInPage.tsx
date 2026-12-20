import BatchLog from '../components/BatchLog';
import { useState, useEffect } from 'react';
import { Button, Form, Input, Toast, Calendar, Card, NavBar, Modal, ProgressBar } from 'antd-mobile';
import { CheckInPayload } from '../../shared/types';
import { authHeader } from '../auth';
import { postNdjson } from '../ndjson';
import dayjs from 'dayjs';

interface Props {
  lineUserId: string;
  onBack: () => void;
}

export default function CheckInPage({ lineUserId, onBack }: Props) {
  const [dates, setDates] = useState<string[]>([]);
  const [showCalendar, setShowCalendar] = useState(false);
  const [startTime, setStartTime] = useState('08:45');
  const [endTime, setEndTime] = useState('17:45');
  const [reason, setReason] = useState('忘記打卡');
  const [attendanceData, setAttendanceData] = useState<any[]>([]);
  
  const [progress, setProgress] = useState({ visible: false, title: '', current: 0, total: 0, logs: [] as string[] });

  useEffect(() => {
    fetchAttendance(dayjs());
  }, []);

  const fetchAttendance = async (date: dayjs.Dayjs) => {
    try {
      const res = await fetch(`/api/personal/attendance?lineUserId=${lineUserId}&year=${date.year()}&month=${date.month() + 1}`, {
        headers: { ...authHeader() }
      });
      const data = await res.json();
      if (data.success) {
        setAttendanceData(() => {
            // Merge or replace? Replace for now as we only show current view usually
            return data.data;
        });
      }
    } catch (e) { console.error('Fetch attendance failed', e); }
  };

  const toggleDate = (date: Date | null) => {
    if (!date) return;
    const d = dayjs(date).format('YYYY-MM-DD');
    setDates(prev => {
        if (prev.includes(d)) {
            return prev.filter(i => i !== d);
        }
        return [...prev, d];
    });
  };

  const onCheckIn = async () => {
    if (!dates || dates.length === 0) {
       Toast.show('請選擇日期');
       return;
    }
    
    if (!startTime && !endTime) {
       Toast.show('請至少填寫上班或下班時間');
       return;
    }
    
    setProgress({ visible: true, title: '補打卡申請中', current: 0, total: dates.length, logs: [] });

    try {
      const payload: CheckInPayload = {
        lineUserId,
        dates: dates, // Already strings
        timeStart: startTime || undefined,
        timeEnd: endTime || undefined,
        reason: reason
      };

      await postNdjson('/api/check-in', payload, (data) => {
        if (data.type === 'start') {
           setProgress(prev => ({ ...prev, total: data.total }));
        } else if (data.type === 'progress') {
           setProgress(prev => ({
             ...prev,
             current: data.index,
             // 同 AuditPage：失敗原因由伺服器送來，一定要顯示，否則無從診斷。
             logs: [
               data.status === 'success'
                 ? `[成功] 申請完成: ${data.key}`
                 : `[失敗] ${data.key}: ${data.error || '未提供原因'}`,
               ...prev.logs,
             ]
           }));
        } else if (data.type === 'done') {
           setProgress(prev => ({ ...prev, title: '處理完成 · 成功 ' + data.successCount + ' 筆' }));
        }
      });
    } catch (err: any) {
      setProgress(prev => ({ ...prev, visible: false }));
      Toast.show({ icon: 'fail', content: err.message || '申請失敗' });
    }
  };

  const progressModal = (
    <Modal
      visible={progress.visible}
      content={
        <div>
          <div style={{ marginBottom: 10, fontWeight: 'bold' }}>
            {progress.title} ({progress.current}/{progress.total})
          </div>
          <ProgressBar 
            percent={progress.total > 0 ? (progress.current / progress.total) * 100 : 0} 
            style={{ marginBottom: 15 }}
          />
          <BatchLog logs={progress.logs} done={progress.title.startsWith('處理完成')} close={onBack}/>
        </div>
      }
      closeOnMaskClick={false}
      showCloseButton={false}
    />
  );

  return (
    <div style={{ background: 'var(--color-background)', minHeight: '100vh' }}>
      <NavBar onBack={onBack}>補打卡申請</NavBar>
      <div style={{ padding: 20 }}>
        
        <Card title='1. 選擇日期' style={{ marginBottom: 16 }}>
          <Button onClick={() => setShowCalendar(true)} block fill='outline'>
            {dates.length > 0 ? `已選 ${dates.length} 天` : '點此選擇日期'}
          </Button>
          {showCalendar && (
            <div style={{ marginTop: 10 }}>
              <div className='custom-calendar'>
                <Calendar
                  selectionMode='single'
                  value={null}
                  onChange={toggleDate}
                  onPageChange={(year, month) => {
                    fetchAttendance(dayjs(`${year}-${month}-01`));
                  }}
                  renderDate={(date) => {
                    const dStr = dayjs(date).format('YYYY-MM-DD');
                    const isSelected = dates.includes(dStr);
                    const att = attendanceData.find(a => a.date === dStr);
                    const isNonWorkDay = att && !att.isWorkDay;
                    const isException = att && att.exceptionName; // CARD_DATA_NAME 有值

                    let textColor = 'inherit';
                    if (isSelected) textColor = '#fff';
                    else if (isException) textColor = '#FA8C16'; // Orange for Exception (Warning)
                    else if (isNonWorkDay) textColor = '#FF4D4F'; // Red for Holiday

                    return (
                      <div
                        style={{
                          background: isSelected ? 'var(--adm-color-primary)' : 'transparent',
                          color: textColor,
                          borderRadius: '50%',
                          display: 'flex', justifyContent: 'center', alignItems: 'center',
                          width: '32px', height: '32px', margin: '0 auto',
                          fontWeight: (isNonWorkDay || isException) ? 'bold' : 'normal',
                          border: isException && !isSelected ? '1px solid #FA8C16' : 'none' // Add border for exception to make it pop
                        }}
                      >
                        {date.getDate()}
                      </div>
                    );
                  }}
                />
              </div>
              <Button block fill='none' onClick={() => setShowCalendar(false)}>確定日期</Button>
            </div>
          )}
        </Card>

        <Card title='2. 填寫時間與事由' style={{ marginBottom: 16 }}>
            <Form layout='horizontal'>
              <Form.Item 
                label='上班時間'
                extra={<Button size='small' onClick={() => setStartTime('')}>清除</Button>}
              >
                <Input type='time' value={startTime} onChange={setStartTime} />
              </Form.Item>
              <Form.Item 
                label='下班時間'
                extra={<Button size='small' onClick={() => setEndTime('')}>清除</Button>}
              >
                <Input type='time' value={endTime} onChange={setEndTime} />
              </Form.Item>
              <Form.Item label='補卡事由'>
                <Input value={reason} onChange={setReason} placeholder='例如: 忘記打卡' />
              </Form.Item>
            </Form>
        </Card>

        <section className="preview">
          <strong>補卡摘要 · {dates.length} 天</strong>
          <span>{[startTime && '上班 ' + startTime, endTime && '下班 ' + endTime].filter(Boolean).join('　') || '請填寫時間'}</span>
          <details><summary>查看日期</summary>{[...dates].sort().join('、') || '請先選日期'}</details>
        </section>
        <div className="submit-bar"><Button
          block 
          color='primary' 
          size='large' 
          onClick={onCheckIn} 
          disabled={dates.length === 0}
        >
          送出補卡申請（{dates.length} 天）
        </Button></div>
      </div>
      {progressModal}
    </div>
  );
}
