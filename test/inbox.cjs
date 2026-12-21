// node --import tsx --test test/inbox.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.DOTENV_CONFIG_PATH = 'test/nonexistent.env'
process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
process.env.JWT_SECRET = 'test-only'
const offline = () => { throw Error('Unexpected network access') }
require('node:net').Socket.prototype.connect = offline
global.fetch = offline
let query, update
const db = {notice:{
  findMany: async options => { query = options; return Array.from({length:31},(_,i)=>({id:50-i})) },
  count: async ({where}) => { assert.equal(where.owner,7); assert.equal(where.readAt,null); return 31 },
  updateMany: async options => { update = options }
}}
require('@prisma/client').PrismaClient = class { constructor(){return db} }
const { mobileRoutes } = require('../src/server/services/mobile')
const { HRService } = require('../src/server/services/hr.service')
const { HR104Adapter } = require('../src/server/adapters/hr104.adapter')
const { AuthService } = require('../src/server/services/auth.service')
async function call(path,params={},body) {
  let result
  await mobileRoutes.stack.find(s=>s.route?.path===path).route.stack[0].handle(
    {query:params,body}, {locals:{owner:7},json:r=>result=r,sendStatus:n=>result=n})
  return result
}
test('inbox limits dates, owners and page size', async () => {
  assert.equal((await call('/unread')).unread,31)
  const page = await call('/inbox',{before:'51',filter:'unread',owner:123})
  assert.equal(page.items.length,30)
  assert.equal(page.more,true)
  assert.equal(query.where.owner,7)
  assert.equal(query.where.readAt,null)
  assert.equal(query.where.id.lt,51)
  assert.ok(Math.abs(Date.now()-query.where.createdAt.gte-30*86400000)<2000)
  await call('/inbox',{filter:'punch'})
  assert.ok(query.where.event.in.includes('failure'))
  await call('/inbox',{filter:'system'})
  assert.ok(!query.where.event.notIn.includes('newDevice'))
  assert.equal(await call('/inbox',{before:'-1'}),400)
})
test('read changes are owner scoped and invalid ids never mark all', async () => {
  assert.equal(await call('/read',{}, {id:8}),204)
  assert.equal(update.where.id,8)
  assert.equal(update.where.owner,7)
  assert.equal(update.where.readAt,null)
  assert.equal(await call('/read',{}, {id:null}),400)
  assert.equal(await call('/read',{}, {owner:3}),400)
  assert.equal(await call('/read',{}, {}),204)
  assert.equal(update.where.id,undefined)
  assert.equal(update.where.owner,7)
})
test('leave preserves zero, decimals, missing values and full dates', async () => {
  AuthService.getUserCredentials = async()=>({})
  HR104Adapter.getLeaveStatus = async()=>'<table>'+['0小時','','1.5小時'].map(balance =>
    '<tr><td colspan="2">假勤名稱：範例</td></tr><tr><td>可休說明</td><td>8小時 / 2027/12/31</td></tr><tr><td>已休說明</td><td>2.5小時</td></tr><tr><td>剩餘說明</td><td>'+balance+'</td></tr>').join('')+'</table>'
  const rows = await HRService.getLeaveStatus('fixture')
  assert.deepEqual(rows.map(r=>r.balance),['0小時','','1.5小時'])
  assert.equal(rows[0].name,'範例')
  assert.equal(rows[0].used,'2.5小時')
  assert.equal(rows[0].expiry,'2027/12/31')
  assert.equal(rows[0].total,'8小時')
})
