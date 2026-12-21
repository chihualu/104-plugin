export interface AttendanceRecord {
  empId: string;
  empName: string;
  dept: string;
  date: string;
  info: string;
}

export function onlyOvertime(record: AttendanceRecord) {
  return record.info?.trim() === '超時出勤';
}

export function groupAttendance(rows: AttendanceRecord[]) {
  const groups = new Map<string, AttendanceRecord[]>();
  for (const row of rows) {
    const id = row.empId || JSON.stringify([row.empName,row.dept]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  return Array.from(groups, ([id,records]) => ({
    id, name: records[0].empName, dept: records[0].dept,
    records: records.sort((a,b) => b.date.localeCompare(a.date))
  })).sort((a,b) => b.records.length - a.records.length ||
    b.records[0].date.localeCompare(a.records[0].date));
}
