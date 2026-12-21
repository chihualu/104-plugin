import BatchLog from '../components/BatchLog';
import { useEffect, useState } from 'react';
import { Button, Toast, Modal, ProgressBar, NavBar } from 'antd-mobile';
import axios from 'axios';
import FullScreenLoading from '../components/FullScreenLoading';
import { postNdjson } from '../ndjson';

interface Approval {
  EnWorksheetDataID: string;
  WorksheetDataNO?: string;
  ApplyName?: string;
  ApplyDeptName?: string;
  ApplyDatetime?: string;
  WsdStatus?: string;
  _category?: string;
  leave?: { kind:string; start:string; end:string; hours:string } | null;
}

function category(item: Approval) {
  return item._category?.replace(/^Provision_/, '').trim() || '其他表單';
}

interface Props {
  lineUserId: string;
  onBack: () => void;
}

export default function AuditPage({ lineUserId, onBack }: Props) {
  const [auditList, setAuditList] = useState<Approval[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const keys = [...new Set(auditList.map(item => item.EnWorksheetDataID).filter(Boolean))];
  const all = keys.length > 0 && selectedKeys.length === keys.length;
  const [progress, setProgress] = useState({ visible: false, title: '', current: 0, total: 0, logs: [] as string[] });

  useEffect(() => {
    const ctl = new AbortController();
    setLoadingAudit(true);
    setFailed(false);
    setAuditList([]);
    setSelectedKeys([]);
    axios.get('/api/audit/list', {params:{lineUserId, leave:1},signal:ctl.signal})
      .then(({data}) => {
        if (ctl.signal.aborted) return;
        if (!data.success || !Array.isArray(data.data)) throw new Error('invalid list');
        const list: Approval[] = data.data;
        setAuditList(list);
        setSelectedKeys([...new Set(list.map(item => item.EnWorksheetDataID).filter(Boolean))]);
      })
      .catch(() => { if (!ctl.signal.aborted) setFailed(true); })
      .finally(() => { if (!ctl.signal.aborted) setLoadingAudit(false); });
    return () => ctl.abort();
  }, [lineUserId,retry]);

  const onApprove = async () => {
    if (selectedKeys.length === 0) return;
    
    setProgress({ visible: true, title: '簽核執行中', current: 0, total: selectedKeys.length, logs: [] });

    try {
      await postNdjson('/api/audit/approve', { lineUserId, approvalKeys: selectedKeys }, (data) => {
        if (data.type === 'start') {
           setProgress(prev => ({ ...prev, total: data.total }));
        } else if (data.type === 'progress') {
           setProgress(prev => ({
             ...prev,
             current: data.index,
             // 失敗時一定要把 data.error 顯示出來：伺服器有送，之前卻被丟掉，
             // 導致畫面只看得到「失敗」兩個字，完全無從判斷是連線問題還是單據本身的問題。
             logs: [
               data.status === 'success'
                 ? `[成功] 單據處理完成 (${data.index}/${data.total})${data.ms ? ` ${(data.ms / 1000).toFixed(1)}s` : ''}`
                 : `[失敗] (${data.index}/${data.total})${data.ms ? ` ${(data.ms / 1000).toFixed(1)}s` : ''} ${data.error || '未提供原因'}`,
               ...prev.logs,
             ]
           }));
        } else if (data.type === 'done') {
           // 把整批耗時留在畫面上（含「104 花了多久」vs「我們自己等了多久」），
           // 使用者回報「好慢」時才有具體數字可以對。
           if (data.totalMs) {
             setProgress(prev => ({
               ...prev,
               logs: [
                 `[統計] 總計 ${(data.totalMs / 1000).toFixed(1)}s（104 ${(data.apiMs / 1000).toFixed(1)}s、間隔等待 ${(data.sleepMs / 1000).toFixed(1)}s）`,
                 ...prev.logs,
               ],
             }));
           }
           setProgress(prev => ({ ...prev, title: '處理完成 · 成功 ' + data.successCount + ' 筆' }));
        }
      });
    } catch (err: any) {
      setProgress(prev => ({ ...prev, visible: false }));
      Toast.show({ icon: 'fail', content: err.message || '簽核失敗' });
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
    <div className="ehr-page">
      <NavBar onBack={onBack}>表單簽核</NavBar>
      <FullScreenLoading visible={loadingAudit} text="讀取中…" />
      {!loadingAudit && <main className="desk approvals">
        {failed ? <div className="empty">無法取得簽核清單
          <Button block onClick={() => setRetry(n => n+1)}>重新讀取</Button>
        </div> : !auditList.length ? <div className="empty">目前沒有待簽核文件</div> : <>
          <div className="approval-count">
            <strong>已選 {selectedKeys.length} ／ 共 {auditList.length} 筆</strong>
            <Button size="small" disabled={!keys.length} onClick={() => setSelectedKeys(all ? [] : keys)}>
              {all ? '取消全選' : '全選'}
            </Button>
          </div>
          {[...new Set(auditList.map(category))].map(title => {
            const group = auditList.filter(item => category(item) === title);
            return <section key={title}>
              <h2>{title} · {group.length} 筆</h2>
              {group.map((item,i) => {
                const id = item.EnWorksheetDataID;
                const checked = selectedKeys.includes(id);
                return <label className={'paper approval' + (checked ? ' chosen' : '')} key={i}>
                  <input type="checkbox" checked={checked} disabled={!id} onChange={() =>
                    setSelectedKeys(current => current.includes(id) ? current.filter(k => k !== id) : [...current,id])} />
                  <span className="approval-body">
                    <span className="approval-person"><strong>{item.ApplyName || '未提供姓名'}</strong>
                      {item.ApplyDeptName && <span>{item.ApplyDeptName}</span>}
                    </span>
                    {title.includes('請假單') && <span className="approval-leave">
                      <strong>{item.leave?.kind || '假別未取得'}</strong>
                      {item.leave?.hours && <b>{item.leave.hours}</b>}
                      <span>{item.leave?.start && item.leave.end
                        ? item.leave.start + ' 至 ' + (item.leave.end.split(' ')[0] === item.leave.start.split(' ')[0]
                          ? item.leave.end.split(' ')[1] : item.leave.end)
                        : '未取得完整假勤日期，請至 104 核對'}</span>
                    </span>}
                    {item.WsdStatus && <span className="approval-stage">{item.WsdStatus}</span>}
                    <span className="approval-field">申請時間 <b>{item.ApplyDatetime || '未提供'}</b></span>
                    <span className="approval-field">表單單號 <b>{item.WorksheetDataNO || '未提供'}</b></span>
                    {!id && <small>缺少簽核識別碼，無法選取</small>}
                  </span>
                </label>;
              })}
            </section>;
          })}
        </>}
      </main>}
      {!loadingAudit && !failed && auditList.length > 0 && (
        <div className="submit-bar pinned">
          <Button block color="primary" size="large" onClick={onApprove} disabled={!selectedKeys.length || progress.visible}>
            一鍵簽核（{selectedKeys.length} 筆）
          </Button>
        </div>
      )}
      {progressModal}
    </div>
  );
}
