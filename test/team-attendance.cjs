const test = require('node:test')
const assert = require('node:assert/strict')
const {groupAttendance, onlyOvertime} = require('../src/client/teamAttendance')
const row = (info,empId='1',date='2026-12-01') => ({info,empId,date,empName:'同名',dept:'測試部門'})
test('hide only standalone overtime, retain mixed exceptions',()=>{
  const rows = [row('超時出勤'),row(' 超時出勤 '),row('應刷未刷/超時出勤'),row('遲到'),row('出勤異常/應刷未刷')]
  assert.deepEqual(rows.filter(r=>!onlyOvertime(r)),rows.slice(2))
  assert.equal(rows.length,5)
})
test('same name employees are counted separately, latest dates first',()=>{
  const rows = [row('公假','2'),row('事假'),row('公假','1','2026-12-03')]
  const groups=groupAttendance(rows)
  assert.equal(groups.length,2)
  assert.equal(groups[0].records.length,2)
  assert.equal(groups[0].records[0].date,'2026-12-03')
  assert.deepEqual(groupAttendance([]),[])
})
