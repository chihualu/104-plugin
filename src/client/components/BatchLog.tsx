import { Button } from 'antd-mobile';

export default function BatchLog({logs,done,close}:{logs:string[];done:boolean;close:()=>void}) {
  const errors = logs.filter(log => log.startsWith('[失敗]'));
  const other = logs.filter(log => !log.startsWith('[失敗]'));
  return <>
    <div className="batch-log">
      {errors.length > 0 && <details open><summary>失敗 {errors.length} 筆</summary>
        {errors.map((log,i) => <p key={i}>{log}</p>)}</details>}
      {other.map((log,i) => <div key={i}>{log}</div>)}
    </div>
    {done && <Button block color="primary" onClick={close}>完成並返回</Button>}
  </>;
}
