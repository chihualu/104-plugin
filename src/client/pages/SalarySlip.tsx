import { useLayoutEffect, useRef } from 'react';
import DOMPurify from 'dompurify';
import { CloseOutline } from 'antd-mobile-icons';
import './SalaryPage_Modern.css';

type Item = { label: string; value: string; type?: 'info' | 'earning' | 'deduction' };
export type SalaryDetail = { title: string; items?: Item[]; html?: string };

const totals = ['實發金額', '應發總額', '應扣總額', '應稅總額'];
const metadata = ['姓名', '名稱', '計薪週期', '計薪期間', '發薪日期'];
const keyOf = (label: string) => label.replace(/[\s：:]/g, '');

function Value({ item }: { item: Item }) {
  const key = keyOf(item.label);
  const dates = /^計薪/.test(key) && item.value.match(/^(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*[~～至]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})$/);
  return dates ? <><span>{dates[1]}</span> 至 <span>{dates[2]}</span></> : item.value;
}

function Rows({ items }: { items: Item[] }) {
  return <dl className="pay-rows">{items.map((item, index) => {
    const key = keyOf(item.label);
    const deduction = key === '應扣總額' || (!totals.includes(key) && !metadata.includes(key) && item.type === 'deduction');
    return <div className="pay-row" key={index}>
      <dt>{item.label}</dt>
      <dd className={deduction ? 'pay-deduction' : undefined}><Value item={item} /></dd>
    </div>;
  })}</dl>;
}

export function SalarySlip({ detail, onClose }: { detail: SalaryDetail; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    el.showModal();
    return () => {
      el.close();
      document.body.style.overflow = overflow;
    };
  }, []);

  const summary: Item[] = [], info: Item[] = [], lines: Item[] = [];
  const items = detail.items ?? [];
  for (const item of items) {
    const key = keyOf(item.label);
    if (key === '名稱' && item.value.trim() === detail.title.trim()) continue;
    if (totals.includes(key)) summary.push(item);
    else if (metadata.includes(key)) info.push(item);
    else lines.push(item);
  }
  summary.sort((a, b) => totals.indexOf(keyOf(a.label)) - totals.indexOf(keyOf(b.label)));
  const net = summary.length && keyOf(summary[0].label) === '實發金額' ? summary.shift() : undefined;

  return <dialog ref={dialog} className="pay-slip" aria-labelledby="pay-title" onCancel={onClose}>
    <header>
      <h2 id="pay-title">{detail.title}</h2>
      <button type="button" aria-label="關閉薪資明細" onClick={onClose}><CloseOutline fontSize={22} /></button>
    </header>
    <div className="pay-scroll">
      <div className="pay-content">
        {(net || summary.length > 0) && <section className="pay-summary" aria-label="薪資摘要">
          {net && <div className="pay-net"><div>{net.label}</div><strong>{net.value}</strong></div>}
          {summary.length > 0 && <Rows items={summary} />}
        </section>}
        {info.length > 0 && <section><h3>發薪資訊</h3><Rows items={info} /></section>}
        {lines.length > 0 && <section><h3>薪資項目</h3><Rows items={lines} /></section>}
        {!items.length && (detail.html
          ? <section className="pay-original" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(detail.html) }} />
          : <p>查無薪資明細</p>)}
      </div>
    </div>
  </dialog>;
}
