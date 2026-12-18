// Execute with tsx/cjs and a disposable database on an isolated loopback network.
const assert = require('node:assert/strict')
const axios = require('axios')
assert.equal(process.env.DATABASE_URL, 'postgresql://postgres@127.0.0.1:5432/postgres')
assert.equal(process.env.JWT_SECRET, 'test-only')
let mode = 'ok'
const requests = []
const years = ['2026','2025','2024'].map(SALARY_YEAR => ({ SALARY_YEAR }))
const list = Array.from({length:16}, (_,i) => ({ SALARY_CLOSE_ID:String(i), SALARY_NAME:'mock' }))
axios.defaults.adapter = async config => {
  const ep = config.url.split('/').pop()
  requests.push({ep,headers:config.headers,body:config.data})
  const headers = {}
  if (ep === 'Login') headers['set-cookie'] = ['A=x==; Path=/; HttpOnly', 'B=2; Secure']
  if (mode === 'rotate') headers['set-cookie'] = ['B=3; Path=/; Secure', 'C=4; SameSite=Lax']
  if (mode === 'parallel') headers['set-cookie'] = [ep + '=new; Path=/']
  if (mode === '404') throw Object.assign(new Error('unavailable'),{response:{status:404},config})
  const rows = {GetEmpSalaryYear:years,GetEmpSalaryName:list,GetEmpSalaryData:[{ShowData:'mock'}]}[ep]
  const result = ep === 'Login' ? '%02ABC%40' : rows ? JSON.stringify({Tables:[{Rows:rows}]}) : ''
  const data = mode === 'bad' ? '<html/>' :
    '<FunctionExecResult xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://tempuri.org/">' +
    (mode === 'reject' ? '<IsSuccess>false</IsSuccess><ReturnMessage>驗證碼錯誤</ReturnMessage>' :
      '<IsSuccess>true</IsSuccess>' + (result ? '<ReturnObject xsi:type="xsd:string">'+result+'</ReturnObject>' :
        '<ReturnMessage>驗證成功(Success)！</ReturnMessage>')) + '</FunctionExecResult>'
  return {config,headers,status:200,data}
}
const {AuthService:auth} = require('../src/server/services/auth.service')
const {HRService:hr} = require('../src/server/services/hr.service')
const {mergeCookies} = require('../src/server/adapters/hr104.cookies')
const {seal} = require('../src/server/encryption')
const db = new (require('@prisma/client').PrismaClient)()
const uid = 'offline-salary-'+Date.now()
async function run() {
  assert.equal(mergeCookies('A=a; B=b', ['A=; Max-Age=0','B=b; Expires=Wed, 01 Jan 2020 00:00:00 GMT']), '')
  await auth.bindUser(uid,{groupUBINo:'00000000',companyID:'1',empId:'DEMO',password:'mock'})
  const creds = () => auth.getUserCredentials(uid)
  assert.equal((await creds()).cookies,'A=x==; B=2')
  await db.userBinding.update({where:{lineUserId:uid},data:{cookies:seal(
    'A=x==; Path=/; HttpOnly; B=2; Domain=example.invalid; SameSite=Lax; Secure',uid,'cookie')}})
  await hr.verifySalaryCode(uid,'mock')
  assert.equal((await creds()).cookies,'A=x==; B=2')
  assert.deepEqual(await hr.getSalaryYears(uid),years)
  assert.deepEqual(await hr.getSalaryList(uid,'2026'),list)
  assert.equal((await hr.getSalaryDetail(uid,'1')).html,'mock')
  const suffixes = ['language=zh-tw&code=mock','language=zh-tw','year=2026&language=zh-tw','SALARY_CLOSE_ID=1&language=zh-tw']
  requests.slice(1).forEach(({headers:h,body},i) => {
    assert.equal(h.Cookie,'A=x==; B=2')
    assert.equal(h.Referer,h.Origin+'/wfmobileweb/'+(i===0?'verification.htm':'GetEmpSalarylist.htm'))
    assert.equal(h.Accept,'application/xml, text/xml, */*; q=0.01')
    assert.equal(h['Content-Type'],'application/x-www-form-urlencoded; charset=UTF-8')
    assert.equal(body,'key=%2502ABC%2540&groupUBINo=00000000&companyID=1&account=DEMO&'+suffixes[i])
  })
  mode='rotate'
  await hr.verifySalaryCode(uid,'mock')
  assert.equal((await creds()).cookies,'A=x==; B=3; C=4')
  mode='parallel'
  await Promise.all([hr.getSalaryYears(uid),hr.getSalaryList(uid,'2026')])
  const current=await creds()
  assert.match(current.cookies,/GetEmpSalaryYear=new/)
  assert.match(current.cookies,/GetEmpSalaryName=new/)
  assert.ok(current.dbUser.cookies.startsWith('v1.'))
  for (const [m,code,status] of [['404','SALARY_NOT_FOUND',502],['bad','SALARY_FORMAT',502],['reject','SALARY_CODE',422]]) {
    mode=m
    await assert.rejects(hr.verifySalaryCode(uid,'mock'),e=>e.status===status && e.salaryCode===code)
  }
  assert.equal((await creds()).cookies,current.cookies)
  console.log('PASS salary XML, forms, headers, legacy cleanup, preservation, rotation, concurrent encrypted merge, deletion, error mapping')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect())
