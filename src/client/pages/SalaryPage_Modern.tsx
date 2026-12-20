import { SalarySlip, type SalaryDetail } from './SalarySlip';
import { useEffect, useState } from 'react';
import { NavBar, Form, Input, Button, Toast, Tabs, AutoCenter, Card, Grid } from 'antd-mobile';
import { LoopOutline, CheckShieldOutline, PayCircleOutline, BillOutline } from 'antd-mobile-icons';
import axios from 'axios';

const messages: Record<string, string> = {
  SALARY_CODE: '驗證碼不正確，請確認後再試',
  SALARY_SESSION: '104 薪資存取未獲授權，請重新驗證',
  SALARY_NOT_FOUND: '104 薪資服務回傳 404，請稍後再試',
  SALARY_FORMAT: '104 薪資回應格式異常，請稍後再試',
  SALARY_REJECTED: '104 未接受這次請求，請確認驗證狀態',
  SALARY_UPSTREAM: '104 薪資服務暫時無法使用，請稍後再試'
};

interface Props {
  lineUserId: string;
  onBack: () => void;
}

export default function SalaryPage({ lineUserId, onBack }: Props) {
  // Remount to discard the slip, list, summary and late responses together.
  const [revision, setRevision] = useState(0);
  return <SalaryView key={lineUserId + ':' + revision} lineUserId={lineUserId} onBack={onBack}
    lock={() => setRevision(current => current === revision ? current + 1 : current)} />;
}

function SalaryView({ lineUserId, onBack, lock }: Props & { lock: () => void }) {
  const [deadline, setDeadline] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const check = () => { if (Date.now() >= deadline) lock(); };
    const timer = window.setTimeout(lock, Math.max(0, deadline - Date.now()));
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [deadline, lock]);
  const [step, setStep] = useState<'VERIFY' | 'LIST'>('VERIFY');
  const [years, setYears] = useState<string[]>([]);
  const [currentYear, setCurrentYear] = useState<string>('');
  const [salaryList, setSalaryList] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState<SalaryDetail | null>(null);
  const [, setLoadingDetail] = useState(false);
  
  const reportFailure = (err: unknown, fallback: string) => {
    const response = axios.isAxiosError(err) ? err.response : undefined;
    const reason = response?.data?.code;
    if (reason === 'SALARY_SESSION') lock();
    Toast.show({ icon: 'fail', content: response?.status === 429
      ? '操作太頻繁，請稍後再試' : messages[reason] || fallback });
  };

  // 1. Verify
  const onVerify = async (values: any) => {
    setLoading(true);
    try {
      const res = await axios.post('/api/salary/verify', { lineUserId, code: values.code });
      if (res.data.success) {
        const remaining = Date.parse(res.data.expiresAt) - (Date.parse(res.headers.date) || Date.now());
        if (!(remaining > 0)) { lock(); return; }
        setDeadline(Date.now() + Math.min(remaining, 300000));
        Toast.show({ icon: 'success', content: '驗證成功' });
        // 驗證成功後，抓取年份
        fetchYears();
      }
    } catch (err) {
      reportFailure(err, '無法完成驗證，請稍後再試');
      setLoading(false);
    }
  };

  // 2. Fetch Years
  const fetchYears = async () => {
    try {
      const res = await axios.get(`/api/salary/years?lineUserId=${lineUserId}`);
      if (res.data.success) {
        const list = res.data.data;
        if (list.length > 0) {
          const yList = list.map((i: any) => i.SALARY_YEAR);
          setYears(yList);
          setCurrentYear(yList[0]);
          
          // 切換到列表模式
          setStep('LIST');
          
          // 抓取第一年的資料
          fetchList(yList[0]);
        } else {
          Toast.show('查無薪資年份資料');
          setLoading(false);
        }
      }
    } catch (err) {
      reportFailure(err, '取得年份失敗');
      setLoading(false);
    }
  };

  // 3. Fetch List & Summary
  const fetchList = async (year: string) => {
    setLoading(true);
    setLoadingSummary(true);
    setSummary(null);
    setSalaryList([]); 
    
    // 平行呼叫 List 和 Summary
    axios.get(`/api/salary/list?lineUserId=${lineUserId}&year=${year}`)
      .then(res => {
        if (res.data.success) setSalaryList(res.data.data);
      })
      .catch(err => reportFailure(err, '取得薪資單失敗'))
      .finally(() => setLoading(false));

    axios.get(`/api/salary/summary?lineUserId=${lineUserId}&year=${year}`)
      .then(res => {
        if (res.data.success) setSummary(res.data.data);
      })
      .catch(err => reportFailure(err, '取得年度總覽失敗'))
      .finally(() => setLoadingSummary(false));
  };

  // 4. Show Detail
  const showDetail = async (id: string, title: string) => {
    setLoadingDetail(true);
    Toast.show({ icon: 'loading', content: '讀取中...' });
    try {
      const res = await axios.get(`/api/salary/detail?lineUserId=${lineUserId}&id=${id}`);
      if (res.data.success) {
        const { items, html } = res.data.data;
        setSelectedDetail({ title, items, html });
        Toast.clear();
      }
    } catch (err) {
      reportFailure(err, '讀取詳情失敗');
    } finally {
      setLoadingDetail(false);
    }
  };

  // Render: Verify Step
  if (step === 'VERIFY') {
    return (
      <div style={{ background: 'var(--color-background)', minHeight: '100vh' }}>
        <NavBar onBack={onBack}>薪資查詢</NavBar>
        <div style={{ padding: 24, marginTop: 40 }}>
          <AutoCenter>
             <CheckShieldOutline fontSize={64} color='var(--color-primary)' />
          </AutoCenter>
          <div style={{ textAlign: 'center', marginTop: 24, marginBottom: 40 }}>
            <h2 style={{ marginBottom: 8 }}>身份驗證</h2>
            <div style={{ color: 'var(--color-text-secondary)' }}>
                請輸入薪資驗證碼<br/>僅限本次登入使用，最長 5 分鐘
            </div>
          </div>
          
          <Card style={{ borderRadius: 12, border: '1px solid rgba(0,0,0,0.12)', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}>
              <Form layout='vertical' onFinish={onVerify} footer={
                  <Button block type='submit' color='primary' size='large' loading={loading} shape='rounded'>
                      開始驗證
                  </Button>
              }>
                <Form.Item name='code' label='薪資驗證碼' rules={[{ required: true }]}>
                  <Input type='password' placeholder='請輸入驗證碼 (如身分證後四碼)' clearable />
                </Form.Item>
              </Form>
          </Card>
        </div>
      </div>
    );
  }

  // Render: List Step
  return (
    <div style={{ background: 'var(--color-background)', minHeight: '100vh', paddingBottom: 40 }}>
      <NavBar onBack={onBack}>薪資查詢</NavBar>
      <div style={{ background: 'var(--color-background)', borderBottom: '1px solid rgba(0,0,0,0.05)' }}>
        <Tabs activeKey={currentYear} onChange={(key) => { setCurrentYear(key); fetchList(key); }}>
          {years.map(y => (
            <Tabs.Tab title={`${y}年`} key={y} />
          ))}
        </Tabs>
      </div>

      {loading && salaryList.length === 0 ? (
        <AutoCenter style={{ marginTop: 50 }}>
          <LoopOutline fontSize={32} {...({ spin: true } as any)} color='var(--color-primary)' />
        </AutoCenter>
      ) : (
        <div style={{ padding: 16 }}>
          {/* Summary Card */}
          <Card style={{ borderRadius: 16, background: 'linear-gradient(135deg, var(--color-primary) 0%, #8D6E63 100%)', color: '#fff', marginBottom: 20, boxShadow: '0 8px 16px rgba(111, 78, 55, 0.2)' }}>
            <div style={{ fontSize: 16, fontWeight: '500', opacity: 0.9, marginBottom: 16 }}>{currentYear} 年度總覽</div>
            {loadingSummary ? (
                <div style={{ opacity: 0.8 }}>統計中...</div>
            ) : summary ? (
                <Grid columns={2} gap={16}>
                  <div>
                      <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 2 }}>實發金額</div>
                      <div style={{ fontSize: 24, fontWeight: 'bold' }}>${summary.real.toLocaleString()}</div>
                  </div>
                  <div>
                      <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 2 }}>應發總額</div>
                      <div style={{ fontSize: 20, fontWeight: '500' }}>${summary.income.toLocaleString()}</div>
                  </div>
                  <div style={{ borderTop: '1px solid rgba(255,255,255,0.2)', paddingTop: 8 }}>
                      <div style={{ fontSize: 12, opacity: 0.8 }}>應稅總額</div>
                      <div style={{ fontSize: 16 }}>${summary.tax.toLocaleString()}</div>
                  </div>
                  <div style={{ borderTop: '1px solid rgba(255,255,255,0.2)', paddingTop: 8 }}>
                      <div style={{ fontSize: 12, opacity: 0.8 }}>應扣總額</div>
                      <div style={{ fontSize: 16, color: '#ffccc7' }}>-${summary.deduction.toLocaleString()}</div>
                  </div>
                </Grid>
            ) : (
                <div style={{ opacity: 0.8 }}>無統計資料</div>
            )}
          </Card>

          <div style={{ marginBottom: 12, fontSize: 14, fontWeight: 'bold', color: 'var(--color-text-secondary)', marginLeft: 4 }}>薪資明細 ({salaryList.length})</div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {salaryList.map((item, idx) => (
              <Card 
                key={idx} 
                onClick={() => showDetail(item.SALARY_CLOSE_ID, item.SALARY_NAME)}
                style={{ borderRadius: 12, border: '1px solid rgba(0,0,0,0.08)', boxShadow: '0 2px 8px rgba(0,0,0,0.02)' }}
              >
                 <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <div style={{ width: 40, height: 40, borderRadius: 20, background: 'rgba(143, 188, 143, 0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                             <BillOutline fontSize={20} color='var(--color-secondary)' />
                        </div>
                        <div>
                             <div style={{ fontSize: 16, fontWeight: 'bold' }}>{item.SALARY_NAME}</div>
                             <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>點擊查看詳情</div>
                        </div>
                    </div>
                    <PayCircleOutline fontSize={20} color='var(--color-text-tertiary)' />
                 </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {selectedDetail && <SalarySlip detail={selectedDetail} onClose={() => setSelectedDetail(null)} />}
    </div>
  );
}
