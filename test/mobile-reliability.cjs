// Run only against a disposable, migrated local database.
const assert = require('node:assert/strict')
const url = new URL(process.env.DATABASE_URL)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, process.env.EHR_ISOLATED_TEST_PORT)
assert.equal(url.pathname, '/postgres')
assert.equal(process.env.JWT_SECRET, 'test-only')
const { PrismaClient } = require('@prisma/client')
const db = new PrismaClient()
const push = require('web-push')
const keys = push.generateVAPIDKeys()
Object.assign(process.env, {
  VAPID_SUBJECT: 'mailto:test@example.com', VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey
})
const { AuthService } = require('../src/server/services/auth.service')
const { HRService } = require('../src/server/services/hr.service')
const { HRController } = require('../src/server/controllers/hr.controller')
const { SchedulerService } = require('../src/server/services/scheduler.service')
const { HR104Adapter } = require('../src/server/adapters/hr104.adapter')
const { LineBotService } = require('../src/server/services/lineBot.service')
const { notify, drain } = require('../src/server/services/mobile')
const uid = 'mock-' + Date.now()
const profile = { groupUBINo: 'mock', companyID: '1', empId: 'A', password: 'mock' }
let cards = 0
let messages = 0
let usage = 160
global.fetch = async url => ({ ok: true, json: async () => url.endsWith('consumption') ? { totalUsage: usage } : { value: 200 } })
HR104Adapter.login = async () => ({ token:'mock', cookies:'' })
HR104Adapter.insertCard = async () => { cards++ }
LineBotService.pushMessage = async () => { messages++ }
push.sendNotification = async () => { throw Object.assign(new Error('expired'), { statusCode:410 }) }

async function run() {
  const { token } = await AuthService.bindUser(uid, profile)
  const session = await AuthService.verifyToken(token)
  const owner = session.bindingId
  const user = { lineUserId: uid }
  const entry = { date:'2090-01-01', timeRange:['08:00','08:10'], type:'CHECK_IN', lat:25, lng:121 }
  const create = schedules => HRController.createSchedules({user,body:{...user,schedules}},
    {json:()=>{}}, error=>{throw error})
  await assert.rejects(create([entry,{...entry,date:'2000-01-01'}]), e=>e.status===400)
  assert.equal(await db.scheduledTask.count({where:{userId:owner}}),0)
  const concurrent = await Promise.allSettled([create([entry]),create([entry])])
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(concurrent.find(r=>r.status==='rejected').reason.status,409)
  const task = await db.scheduledTask.findFirstOrThrow({where:{userId:owner}})
  const where = {id:task.id}
  await db.scheduledTask.update({where,data:{scheduledAt:new Date(Date.now()-1000)}})
  await Promise.all([HRService.executeScheduledTask(task.id),HRService.executeScheduledTask(task.id)])
  assert.equal(cards,1)
  await drain()
  assert.equal(messages,0)
  assert.equal((await db.notice.findFirstOrThrow({where:{owner,event:'success'}})).outcome,'保留額度，僅站內')
  console.log('PASS atomic batch, duplicate protection, claim, quota reserve')
  const add = data => db.scheduledTask.create({data:{userId:owner,lat:25,lng:121,scheduledAt:new Date(Date.now()-1000),...data}})
  const legacy = await add({scheduledAt:new Date('2091-12-01T13:00:00+08:00')})
  await assert.rejects(create([{...entry,date:'2091-12-01'}]),e=>e.status===409)
  await HRController.classifySchedule({user:session,body:{id:legacy.id,kind:'CHECK_IN'}},{sendStatus:code=>assert.equal(code,204)})
  await create([{...entry,date:'2091-12-01',type:'CHECK_OUT',timeRange:['21:00','21:30']}])
  console.log('PASS legacy shift classification')
  const retry = await add({})
  HR104Adapter.insertCard = async () => {throw Object.assign(new Error('offline'),{code:'ECONNREFUSED'})}
  await HRService.executeScheduledTask(retry.id)
  const saved = await db.scheduledTask.findUniqueOrThrow({where:{id:retry.id}})
  assert.ok(saved.retryAt > new Date() && saved.retryCount===1 && saved.status==='PENDING')
  HR104Adapter.insertCard = async () => {cards++}
  await HRService.executeScheduledTask(retry.id)
  assert.equal(cards,1)
  const unknown = await add({status:'RUNNING',updatedAt:new Date(Date.now()-700000)})
  await SchedulerService.checkMissed(Date.now())
  assert.equal((await db.scheduledTask.findUniqueOrThrow({where:{id:unknown.id}})).status,'UNKNOWN')
  await drain()
  HR104Adapter.verifySalaryCode = async () => {}
  await HRService.verifySalaryCode(session,'mock')
  HR104Adapter.getSalaryList = async () => { throw {response:{status:403}} }
  await assert.rejects(HRService.getSalaryList(session,'2026'), {salaryCode:'SALARY_SESSION'})
  await assert.rejects(HRService.getSalaryYears(session), {salaryCode:'SALARY_SESSION'})
  await AuthService.verifyToken(token)
  console.log('PASS durable retry, uncertain result, 403 preserves binding')
  usage=20
  LineBotService.pushMessage=async()=>{throw Object.assign(new Error('timeout'),{response:{status:503}})}
  await notify(uid,'success','retry test')
  await drain()
  const waiting = await db.notice.findFirstOrThrow({where:{owner,body:'retry test'}})
  assert.ok(waiting.retryAt > new Date() && waiting.attempts===1)
  await db.notice.update({where:{id:waiting.id},data:{retryAt:new Date(0)}})
  LineBotService.pushMessage=async()=>{messages++}
  await drain()
  const sent=await db.notice.findUniqueOrThrow({where:{id:waiting.id}})
  assert.equal(sent.outcome,'已受理')
  assert.equal(sent.attempts,2)
  console.log('PASS notification retry and recovery')
  const channels = {success:'push',failure:'push',expired:'both',missed:'both',monthly:'both',tomorrow:'off',audit:'off'}
  await db.noticePreference.create({data:{owner,channels}})
  await db.pushDevice.create({data:{owner,...require('../src/server/deviceSecrets').protectDevice(owner,'https://example.invalid/'+uid,{}),label:'test'}})
  const before = messages
  await notify(uid,'failure','mock',task.id)
  await drain()
  await drain()
  assert.equal(messages,before+1)
  assert.equal(await db.pushDevice.count({where:{owner}}),0)
  await assert.rejects(AuthService.bindUser(uid,{...profile,empId:'B'}),e=>e.status===409)
  const active = await add({status:'RUNNING'})
  await assert.rejects(AuthService.unbind(uid,session.version),e=>e.status===409)
  await db.scheduledTask.update({where:{id:active.id},data:{status:'COMPLETED'}})
  await AuthService.unbind(uid,session.version)
  await assert.rejects(AuthService.verifyToken(token))
  assert.equal(await db.scheduledTask.count({where:{userId:owner,status:'PENDING'}}),0)
  const second = await AuthService.bindUser(uid,{...profile,empId:'B'})
  assert.notEqual((await AuthService.verifyToken(second.token)).bindingId,owner)
  console.log('PASS expired subscription, LINE fallback, unbind rollback, session revocation, account isolation')
}
run().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1)})
