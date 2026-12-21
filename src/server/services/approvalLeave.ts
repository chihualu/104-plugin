import * as cheerio from 'cheerio';

// Only expose scheduling fields. ShowData also contains private reasons and notes.
export function parseApprovalLeave(html: string) {
  const $ = cheerio.load(html);
  $('script,style').remove();
  $('br').replaceWith(' ');
  const fields = new Map<string,string>();
  $('tr').each((_,row) => {
    const cells = $(row).children('th,td');
    if (cells.length !== 2) return;
    const label = cells.first().text().replace(/\s/g,'').replace(/[：:]$/,'');
    fields.set(label,cells.last().text().replace(/\s+/g,' ').trim());
  });
  const raw = fields.get('可申請假勤項目') || fields.get('假別') || '';
  const kind = raw.replace(/^(.+?)\s*[（(]\s*\1\s*[)）]$/u,'$1');
  const dates = fields.get('假勤日期')?.match(/\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}/g) || [];
  const hours = fields.get('合計時數') || '';
  return { kind, start: dates[0] || '', end: dates[1] || '', hours };
}
