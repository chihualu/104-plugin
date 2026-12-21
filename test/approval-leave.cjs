const test = require('node:test')
const assert = require('node:assert/strict')
process.env.DOTENV_CONFIG_PATH = 'test/nonexistent.env'
process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
process.env.JWT_SECRET = 'test-only'
const offline = () => { throw Error('Unexpected network access') }
require('node:net').Socket.prototype.connect = offline
global.fetch = offline
require('@prisma/client').PrismaClient = class {}
const { parseApprovalLeave } = require('../src/server/services/approvalLeave')
const { HRService } = require('../src/server/services/hr.service')
const { HR104Adapter:adapter } = require('../src/server/adapters/hr104.adapter')
const { AuthService } = require('../src/server/services/auth.service')
const html = kind => '<table><tr><td>可申請假勤項目</td><td>'+kind+'</td></tr>' +
  '<tr><td>假勤日期</td><td>(開始時間) 2026/01/01 14:30<br>(結束時間) 2026/01/02 10:00</td></tr>' +
  '<tr><td>合計時數</td><td>4.5 小時</td></tr><tr><td>請假原因</td><td>private</td></tr></table>'
test('leave fields preserve subtype and duration without private fields',()=>{
  for(const kind of ['公假','公出','事假','特休假']){
    assert.deepEqual(parseApprovalLeave(html(kind+'('+kind+')')),{
      kind,start:'2026/01/01 14:30',end:'2026/01/02 10:00',hours:'4.5 小時'})
  }
  assert.equal(parseApprovalLeave(html('特休假(年度)')).kind,'特休假(年度)')
  assert.equal(parseApprovalLeave('').kind,'')
})
test('only review requests read leave details and one failure leaves other forms intact',async()=>{
  AuthService.getUserCredentials=async()=>({})
  adapter.getApprovalCategories=async()=>['請假單','其他'].map(WorksheetName=>({WorksheetName,wsdCount:'2'}))
  adapter.getApprovalList=async()=>[{EnWorksheetDataID:'a'},{EnWorksheetDataID:'b'}]
  let calls=0
  adapter.getApprovalShowData=async(_,id)=>{calls++;if(id==='b')throw Error();return html('公假')}
  await HRService.getAuditList('test')
  assert.equal(calls,0)
  const list=await HRService.getAuditList('test',true)
  assert.equal(calls,2)
  assert.equal(list[0].leave.kind,'公假')
  assert.equal(list[1].leave,null)
  assert.equal(list[2].leave,undefined)
})
