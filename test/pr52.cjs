// node --import tsx --test test/pr52.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.DOTENV_CONFIG_PATH = 'test/nonexistent.env'
process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
process.env.JWT_SECRET = 'test-only'
const offline = () => { throw Error('Unexpected network access') }
require('node:net').Socket.prototype.connect = offline
global.fetch = offline
const user = { id: 1, lineUserId: 'owner', encryptedToken: 'fake', devices: [] }
const notices = []
const db = {
  $transaction: fn => fn(db),
  $queryRaw: async () => [],
  userBinding: { findUnique: async () => user, findUniqueOrThrow: async () => user },
  notice: { create: async ({data}) => notices.push(data.event), createMany: async () => {} }
}
require('@prisma/client').PrismaClient = class { constructor() { return db } }
let calls = 0, reply
require('axios').defaults.adapter = async config => {
  calls++
  if (reply) throw Object.assign(new Error('mock'), { config, ...reply })
  return { config, status: 200, data: '<FunctionExecResult><IsSuccess>true</IsSuccess></FunctionExecResult>' }
}
const { HRController } = require('../src/server/controllers/hr.controller')
const { HRService } = require('../src/server/services/hr.service')
const { AuthService } = require('../src/server/services/auth.service')
const { DelegationService } = require('../src/server/services/delegation.service')
const { bindingNavigation } = require('../src/client/bindingNavigation')
AuthService.getUserCredentials = async () => ({ dbUser: user })
HRService.logUsage = async () => {}
const res = { status(n) { this.code = n; return this }, json(data) { this.data = data } }
const next = e => { throw e }

test('mixed-case paths cannot downgrade checkin or audit to attendance', async () => {
  const req = {user: {lineUserId: 'agent'}, body: {lineUserId:'owner', lat:1, lng:2}, query:{lineUserId:'owner'}}
  let grant = 'attendance'
  DelegationService.canActAs = async (_, __, scope) => scope === grant
  calls = 0
  for (const [method, path] of [['checkInNow','/CHECK-in/now'], ['getAuditList','/AuDiT/list']]) {
    res.code = 0
    await HRController[method]({...req, path}, res, next)
    assert.equal(res.code, 403)
  }
  assert.equal(calls, 0)
  grant = 'checkin'
  await HRController.checkInNow({...req, path:'/CHECK-in/now'}, res, next)
  assert.equal(calls, 1)
})

for (const kind of ['CHECK_IN','CHECK_OUT',null]) {
  for (const type of ['CHECK_IN','CHECK_OUT']) {
    test('UNKNOWN ' + kind + ' with new ' + type, async () => {
      DelegationService.resolveActable = async () => user
      db.scheduledTask = {
        findMany: async () => [{kind,status:'UNKNOWN',scheduledAt:new Date('2099-01-01T16:30Z')}],
        create: async ({data}) => ({...data,id:2})
      }
      const schedules = [{type,date:'2099-01-02',timeRange:['08:00','09:00'],lat:1,lng:2}]
      const task = HRController.createSchedules({user,body:{lineUserId:'owner',schedules}},res,next)
      if (!kind || kind === type) await assert.rejects(task, {status:409})
      else { await task; assert.equal(res.data.created,1) }
    })
  }
}

function setup(t, time = '2026-12-18T08:30:00+08:00') {
  t.mock.timers.enable({apis:['Date'], now:Date.parse(time)})
  calls = 0
  notices.length = 0
  const row = {id:1,userId:1,user,scheduledAt:new Date(),lat:1,lng:2,retryCount:0,status:'PENDING'}
  const update = async ({data}) => {
    const count = row.retryCount + (data.retryCount?.increment || 0)
    return Object.assign(row,data,{retryCount:count})
  }
  db.scheduledTask = {
    findUnique: async () => row, findUniqueOrThrow: async () => row, update,
    updateMany: async args => {
      if (args.where.status !== row.status || row.retryAt > new Date()) return {count:0}
      await update(args)
      return {count:1}
    }
  }
  return row
}
const run = () => HRService.executeScheduledTask(1)
const timeout = {code:'ECONNABORTED'}
test('four timeouts stop with UNKNOWN and one notification', async t => {
  const row = setup(t)
  reply = timeout
  for (const ms of [5000,10000,15000]) {
    await run()
    assert.equal(row.retryAt - Date.now(), ms)
    assert.equal(row.status, 'PENDING')
    assert.equal(notices.length, 0)
    t.mock.timers.tick(ms)
  }
  await assert.rejects(run(), /mock/)
  assert.equal(calls,4)
  assert.equal(row.status,'UNKNOWN')
  assert.deepEqual(notices,['failure'])
})
for (const error of ['ECONNRESET','ETIMEDOUT','ECONNREFUSED',502,503,504]) {
  test('one retry after ' + error + ' then single success', async t => {
    const row = setup(t)
    reply = typeof error === 'string' ? {code:error} : {response:{status:error}}
    await run()
    assert.equal(row.retryCount,1)
    t.mock.timers.tick(5000)
    reply = null
    await Promise.all([run(),run()])
    assert.equal(row.status,'COMPLETED')
    assert.equal(calls,2)
    assert.deepEqual(notices,['success'])
  })
}
test('explicit refusal is terminal', async t => {
  const row = setup(t)
  reply = {response:{status:403}}
  await assert.rejects(run())
  assert.equal(row.status,'FAILED')
  assert.equal(row.retryCount,0)
})
test('do not schedule across Taiwan midnight', async t => {
  const row = setup(t,'2026-12-18T23:59:56+08:00')
  reply = timeout
  await assert.rejects(run())
  assert.equal(row.status,'UNKNOWN')
  assert.equal(row.retryCount,0)
})
test('a late timer cannot punch the next day', async t => {
  const row = setup(t,'2026-12-18T23:59:50+08:00')
  reply = timeout
  await run()
  t.mock.timers.tick(11000)
  await assert.rejects(run())
  assert.equal(calls,1)
  assert.equal(row.status,'UNKNOWN')
})
test('a later refusal does not erase an uncertain first attempt', async t => {
  const row = setup(t)
  reply = timeout
  await run()
  t.mock.timers.tick(5000)
  reply = {response:{status:403}}
  await assert.rejects(run())
  assert.equal(calls,2)
  assert.equal(row.status,'UNKNOWN')
})
test('a completion write failure never resubmits an accepted punch', async t => {
  const row = setup(t)
  reply = null
  t.mock.method(db, '$transaction', async () => { throw timeout })
  await run()
  await run()
  assert.equal(row.status,'RUNNING')
  assert.equal(calls,1)
  assert.equal(row.retryCount,0)
})
test('foreground preserves normal history and pending task links', () => {
  global.location = {hash:'#salary',pathname:'/'}
  const entries = [{page:'SETTINGS'},{page:'SALARY'}]
  global.window = {location,history:{replaceState(state,_,url){entries[entries.length-1] = {...state,url}}}}
  const storage = new Map([['resumePage','#schedule'],['openTask','42']])
  global.sessionStorage = {getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)}
  for (let i=0;i<10;i++) assert.equal(bindingNavigation('resume',true),undefined)
  assert.deepEqual(entries.pop(),{page:'SALARY'})
  assert.deepEqual(entries[0],{page:'SETTINGS'})
  assert.equal(bindingNavigation('cached',true),'SCHEDULE')
  assert.deepEqual(entries[0],{page:'SCHEDULE',direct:true,url:'/?task=42#schedule'})
  assert.equal(bindingNavigation('resume',false),'BINDING')
  assert.equal(entries[0].page,'BINDING')
})
