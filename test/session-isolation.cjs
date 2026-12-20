// Run with node --import tsx in a disposable, offline Postgres environment.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const express = require('express')
const jwt = require('jsonwebtoken')
const url = new URL(process.env.DATABASE_URL)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, process.env.EHR_ISOLATED_TEST_PORT)
assert.equal(url.pathname, '/postgres')
assert.equal(process.env.JWT_SECRET, 'test-only')
process.env.NODE_ENV = 'production'
process.env.DOTENV_CONFIG_PATH = '/nonexistent-test.env'
const loopbackFetch = global.fetch
global.fetch = () => { throw Error('No external calls allowed') }
require('axios').defaults.adapter = () => { throw Error('Unmocked adapter') }
const { PrismaClient } = require('@prisma/client')
const db = new PrismaClient()
const { AuthService: auth } = require('../src/server/services/auth.service')
const { HR104Adapter: hr } = require('../src/server/adapters/hr104.adapter')
const { DelegationService: delegation } = require('../src/server/services/delegation.service')
const { errorHandler } = require('../src/server/middleware/error.middleware')
const api = require('../src/server/routes/api.routes').default
const uid = randomUUID()
const company = { groupUBINo: '00000000', companyID: uid }
const profile = { ...company, empId: 'owner', password: 'mock' }
const scopes = ['checkin','attendance','audit','schedule']
const expiresAt = new Date(Date.now()+600000).toISOString()
const verify = { lineUserId: uid, code: 'mock' }
hr.login = async () => ({token:'mock-hr', cookies:'base=only'})
hr.getCompanyList = async () => []
let calls = 0
const track = auth => { calls++; return auth.cookies }
hr.verifySalaryCode = async (auth,code) => {
  assert.equal(track(auth),'base=only')
  if (code === 'bad') throw Object.assign(Error('wrong'), {status:422,salaryCode:'SALARY_CODE'})
  auth.cookies = 'salary=' + code
}
hr.getSalaryYears = async auth => [track(auth)]
hr.getSalaryList = async auth => { track(auth); return [] }
hr.getSalaryDetail = async auth => track(auth)
const app = express()
app.use(express.json())
app.use('/api',api)
app.use(errorHandler)
let server
const request = async (token, path, body, status = 200) => {
  const response = await loopbackFetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
    method: body ? 'POST' : 'GET',
    headers: {'content-type':'application/json',cookie:'__Host-ehr='+token,'X-EHR-Client':'1'},
    body:body && JSON.stringify(body)
  })
  assert.equal(response.status,status,path)
  if (status === 204) {
    assert.match(response.headers.get('set-cookie'),/^__Host-ehr=;/)
    return
  }
  if(path.startsWith('check-binding')) assert.equal(response.headers.get('set-cookie'), null)
  return response.json()
}
const reads = ['years','list','summary','detail'].map(p=>'salary/'+p+'?lineUserId='+uid+'&year=2026&id=1')
async function denied(token) {
  const before=calls
  for(const path of reads) assert.equal((await request(token,path,null,403)).code,'SALARY_SESSION')
  assert.equal(calls,before,'unauthorized reads must not call HR')
}

async function lineLogin(previous = '') {
  const response = await loopbackFetch('http://127.0.0.1:'+server.address().port+'/api/check-binding?lineUserId='+uid,{
    headers:{'X-Line-Access':'synthetic-access',cookie:'__Host-ehr='+previous}
  })
  assert.equal(response.status,200)
  const payload=await response.json()
  assert.equal(payload.data.isBound,true)
  assert.equal(payload.data.token,undefined)
  return response.headers.get('set-cookie').match(/^__Host-ehr=([^;]+)/)[1]
}

async function run() {
  server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const {token:a}=await auth.bindUser(uid,profile)
  process.env.LIFF_ID='999-test'
  global.fetch=async input=>{
    const path=new URL(input).pathname
    assert(['/oauth2/v2.1/verify','/v2/profile'].includes(path))
    return {ok:true,json:async()=>path==='/v2/profile'?{userId:uid}:{client_id:'999'}}
  }
  const initial=await lineLogin()
  const b=await lineLogin(initial)
  await assert.rejects(auth.verifyToken(initial))
  const A=await auth.verifyToken(a), B=await auth.verifyToken(b)
  assert.notEqual(A.jti,B.jti)
  assert.equal(A.bindingId,B.bindingId)
  const owner=A.bindingId
  const legacy=jwt.sign({lineUserId:uid,bindingId:owner,version:A.version},'test-only',{audience:'ehr-verified',expiresIn:3600})
  await assert.rejects(auth.verifyToken(legacy))
  await request(a,'check-binding?lineUserId='+uid)
  assert.equal(await db.loginSession.count({where:{bindingId:owner}}),2)

  const agent=uid+'-agent'
  const actorToken=(await auth.bindUser(agent,{...profile,empId:'A'})).token
  const actor=(await auth.verifyToken(actorToken)).bindingId
  const old=await db.delegation.create({data:{granterId:owner,granteeId:actor,scopes,expiresAt:null}})
  const scheduled=await db.scheduledTask.create({data:{userId:owner,actorId:actor,scheduledAt:new Date('2099-01-01T00:00Z'),lat:0,lng:0}})
  const untouched=async()=>{
    assert.deepEqual(await db.delegation.findUnique({where:{id:old.id}}),old)
    assert.deepEqual(await db.scheduledTask.findUnique({where:{id:scheduled.id}}),scheduled)
    assert.equal(await delegation.canActAs(agent,uid,'audit'),true)
    assert.equal((await delegation.resolveActable(agent,uid)).id,owner)
  }
  // Simulate a pre-existing duplicate, bypassing the new binding check in this fixture only.
  const {id, ...copy}=await db.userBinding.findUniqueOrThrow({where:{id:actor}})
  await db.userBinding.create({data:{...copy,lineUserId:uid+'-other'}})
  const grant={granteeEmpId:'A',scopes:['attendance'],expiresAt}
  await request(a,'delegation/grant',grant,409)
  await assert.rejects(auth.bindUser(uid+'-new',{...profile,empId:'A'}),{status:409})
  await auth.bindUser(agent,{...profile,empId:'A'}) // existing account may refresh
  await untouched()
  const race=await Promise.allSettled([1,2].map(i=>auth.bindUser(uid+'-race'+i,{...profile,empId:'B'})))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(race.find(r=>r.status==='rejected').reason.status,409)
  const single={...grant,granteeEmpId:'B'}
  for(const invalid of [
    {expiresAt:null},{expiresAt:undefined},{expiresAt:'bad'},{expiresAt:new Date(0).toISOString()},
    {expiresAt:new Date(Date.now()+367*86400000).toISOString()},
    {scopes:[]},{scopes:['attendance','attendance']},{scopes:['salary']},{scopes}
  ]) await request(a,'delegation/grant',{...single,...invalid},400)
  assert.equal(await db.delegation.count({where:{granterId:owner}}),1)
  await request(a,'delegation/grant',single)
  const scoped=await db.delegation.findFirstOrThrow({where:{granterId:owner,granteeId:{not:actor}}})
  assert.deepEqual(scoped.scopes,['attendance'])
  assert.equal(scoped.expiresAt.toISOString(),expiresAt)
  await request(a,'delegation/grant',{...single,scopes,confirmAllScopes:true})
  assert.deepEqual((await db.delegation.findUnique({where:{id:scoped.id}})).scopes,scopes)
  await untouched()
  console.log('PASS duplicate employee, concurrent binds, finite scoped grants, explicit full grant, legacy grant and task preserved')

  await denied(a)
  const ok=await request(a,'salary/verify',verify)
  const ttl=Date.parse(ok.expiresAt)-Date.now()
  assert(ttl > 290000 && ttl <= 300000)
  for(const path of reads) await request(a,path)
  await denied(b)
  const before=calls
  for(const path of reads) await request(actorToken,path,null,403)
  await request(actorToken,'salary/verify',verify,403)
  assert.equal(calls,before)
  await request(b,'salary/verify',{...verify,code:'second'})
  assert.deepEqual((await request(a,reads[0])).data,['salary=mock'])
  assert.deepEqual((await request(b,reads[0])).data,['salary=second'])
  assert.equal((await auth.getUserCredentials(uid)).cookies,'base=only')
  await db.loginSession.update({where:{id:B.jti},data:{salaryUntil:new Date(0)}})
  await denied(b)
  await auth.cleanupSessions()
  assert.equal((await db.loginSession.findUnique({where:{id:B.jti}})).salaryCookies,null)
  await request(a,'salary/verify',{...verify,code:'bad'},422)
  await denied(a)
  console.log('PASS owner-only four reads, per-login encrypted cookies, expiry and failed verification')

  await request(a,'salary/verify',verify)
  const gate=Promise.withResolvers(), ready=Promise.withResolvers()
  hr.getSalaryYears=async()=>{ready.resolve(); await gate.promise; return ['stale']}
  const delayed=request(a,reads[0],null,403)
  await ready.promise
  await request(a,'logout',{},204)
  gate.resolve()
  assert.equal((await delayed).code,'SALARY_SESSION')
  await request(a,'logout',{},204)
  await request(a,reads[0],null,401)
  await request(a,'check-binding?lineUserId='+uid,null,401)
  await assert.rejects(auth.verifyToken(a))
  await auth.verifyToken(b)
  await denied(b)
  await untouched()
  console.log('PASS idempotent device logout blocks replay and in-flight data, preserves second device and scheduling')

  const late=Promise.withResolvers(), start=Promise.withResolvers()
  hr.verifySalaryCode=async auth=>{start.resolve();await late.promise;auth.cookies='late=1'}
  const pending=request(b,'salary/verify',verify,403)
  await start.promise
  await request(b,'logout',{},204)
  late.resolve()
  assert.equal((await pending).code,'SALARY_SESSION')
  assert.equal(await db.loginSession.count({where:{bindingId:owner}}),0)
  await untouched()
  console.log('PASS in-flight verification cannot restore a logged-out session')
  const timed=await lineLogin()
  const claims=await auth.verifyToken(timed)
  await db.loginSession.update({where:{id:claims.jti},data:{expiresAt:new Date(0)}})
  await assert.rejects(auth.verifyToken(timed))
  await auth.cleanupSessions()
  assert.equal(await db.loginSession.count({where:{bindingId:owner}}),0)
  await untouched()
  console.log('PASS simulated LINE login rotation, server expiry, cleanup and legacy state')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(server) server.close()
  await db.$disconnect()
})
