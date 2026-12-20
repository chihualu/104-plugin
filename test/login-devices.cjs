// Disposable DB only. All HTTP calls go to the in-process loopback fixture.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const express = require('express')
const url = new URL(process.env.DATABASE_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.equal(url.port,process.env.EHR_ISOLATED_TEST_PORT)
assert.equal(url.pathname,'/postgres')
assert.equal(process.env.JWT_SECRET,'test-only')
process.env.NODE_ENV='production'
process.env.DOTENV_CONFIG_PATH='/nonexistent-test.env'
process.env.LIFF_ID='999-offline'
const uid=randomUUID(), other=randomUUID(), admin=randomUUID()
process.env.ADMIN_LINE_IDS=admin
const local=global.fetch
global.fetch=async (input,options)=>{
  const path=new URL(input).pathname
  if(path==='/oauth2/v2.1/verify') return {ok:true,json:async()=>({client_id:'999'})}
  if(path==='/v2/profile') return {ok:true,json:async()=>({userId:options.headers.Authorization.slice(7)})}
  throw Error('Network disabled')
}
require('axios').defaults.adapter=async()=>{throw Error('Unexpected network request')}
const {PrismaClient}=require('@prisma/client')
const db=new PrismaClient()
const {AuthService:auth}=require('../src/server/services/auth.service')
const {HR104Adapter:hr}=require('../src/server/adapters/hr104.adapter')
const {LineBotService:line}=require('../src/server/services/lineBot.service')
const {drain}=require('../src/server/services/mobile')
const routes=require('../src/server/routes/api.routes').default
const {errorHandler}=require('../src/server/middleware/error.middleware')
hr.login=async()=>({token:'mock',cookies:'base=only'})
hr.getCompanyList=async()=>[]
hr.verifySalaryCode=async()=>{}
const phone='iPhone Safari/600 Line/15 Private-Test-Data'
const pc='Windows Chrome/123 Edg/120'
const profile={groupUBINo:'00000000',companyID:randomUUID(),password:'mock',empId:'E-99'}
const delivered=[]
let failOnce=true
line.pushMessage=async (user,body,key)=>{
  if(user!==uid)return
  delivered.push({user,body,key})
  if(failOnce){ failOnce=false;throw Object.assign(Error('mock unavailable'),{response:{status:503}}) }
}
let server
async function call(path,{token='',key='',status=200,method='GET',lineId='',agent=phone,body}={}) {
  const headers={'X-EHR-Client':'1','user-agent':agent,'content-type':'application/json',
    cookie:'__Host-ehr='+token+'; __Host-ehr-device='+key}
  if(lineId)headers['X-Line-Access']=lineId
  const response=await local('http://127.0.0.1:'+server.address().port+'/api/'+path,{
    headers,method,body:body && JSON.stringify(body)
  })
  assert.equal(response.status,status,path)
  const type=response.headers.get('content-type')||''
  const data=type.includes('application/json')?await response.json():undefined
  return {data,cookies:response.headers.getSetCookie()}
}
function unpack(result) {
  const [login,browser]=result.cookies
  assert.match(browser,/^__Host-ehr-device=.*Max-Age=7776000.*HttpOnly.*Secure.*SameSite=Lax/)
  return {token:login.match(/^__Host-ehr=([^;]+)/)[1],key:browser.match(/^__Host-ehr-device=([^;]+)/)[1]}
}
const login=async (lineId,device={},agent=phone)=>unpack(await call('check-binding?lineUserId='+lineId,{...device,lineId,agent}))
const list=async token=>(await call('sessions',{token})).data.sessions
const revoke=(token,id,status=204)=>call('sessions/'+id,{token,method:'DELETE',status})
const force=(token,id,status=204,reason='reported')=>call('usages/sessions/'+id+'/revoke',{token,method:'POST',status,body:{reason}})
const status=(token,expected)=>call('sessions/status',{token,status:expected})

async function run(){
  const app=express()
  app.use(express.json())
  app.use('/api',routes)
  app.use(errorHandler)
  server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const first=unpack(await call('bind',{method:'POST',lineId:uid,body:{...profile,lineUserId:uid}}))
  const owner=(await auth.verifyToken(first.token)).bindingId
  const {token:outsider}=await auth.bindUser(other,{...profile,empId:'other'})
  const {token:root}=await auth.bindUser(admin,{...profile,empId:'admin'})
  const actor=(await auth.verifyToken(outsider)).bindingId
  const grant=await db.delegation.create({data:{granterId:owner,granteeId:actor,scopes:['attendance','checkin','audit','schedule']}})
  const job=await db.scheduledTask.create({data:{userId:owner,actorId:actor,scheduledAt:new Date('2099-01-02T10:00Z'),lat:0,lng:0}})
  const oldBinding=await db.userBinding.findUniqueOrThrow({where:{id:owner}})
  const push=await db.pushDevice.create({data:{owner,endpoint:'fixture:'+randomUUID(),keys:{},label:'fixture'}})
  const alerts=()=>db.notice.findMany({where:{owner,event:'newDevice'}})
  const [notice]=await alerts()
  assert.equal(notice.channel,'line')
  assert.match(notice.body,/iPhone · LINE/)
  assert(!notice.body.includes(uid)&&!notice.body.includes(first.key)&&!notice.body.includes('Private-Test-Data'))
  assert(notice.body.includes((await list(first.token))[0].id.slice(0,8)))
  assert.equal(delivered.length,0)
  await drain()
  assert.equal(delivered.length,1)
  assert((await alerts())[0].retryAt)
  await db.notice.update({where:{id:notice.id},data:{retryAt:new Date(0)}})
  await drain()
  assert.equal(delivered[0].key,delivered[1].key)
  assert.equal((await alerts())[0].outcome,'已受理')
  const cached=await call('check-binding?lineUserId='+uid,first)
  assert.equal(cached.cookies.length,0)
  const a=await login(uid,first)
  await status(first.token,401)
  assert.equal((await alerts()).length,1)
  const b=await login(uid,{},pc)
  assert.equal((await alerts()).length,2)
  assert.notEqual(a.key,b.key)
  await call('sessions',{key:a.key,status:401})
  const sessions=await list(a.token)
  assert.equal(sessions.length,2)
  const current=sessions.find(x=>x.current), remote=sessions.find(x=>!x.current)
  assert.equal(current.newDevice,false)
  assert.equal(remote.newDevice,true)
  assert.equal(remote.device,'Windows · Edge')
  assert.deepEqual(Object.keys(current).sort(),['createdAt','current','device','expiresAt','id','lastSeenAt','newDevice'])
  assert.notEqual(current.id,(await auth.verifyToken(a.token)).jti)
  assert.equal((await list(outsider)).length,1)
  console.log('PASS device cookie, per-browser recognition, LINE alert, retry key, safe list and own session marker')

  await revoke(outsider,remote.id,404)
  await revoke(a.token,current.id,409)
  await revoke(a.token,'invalid',400)
  await status(b.token,204)
  await call('salary/verify',{token:b.token,method:'POST',body:{lineUserId:uid,code:'mock'}})
  await revoke(a.token,remote.id)
  await revoke(a.token,remote.id,404)
  await status(b.token,401)
  await status(a.token,204)
  assert.equal(await db.loginSession.count({where:{publicId:remote.id}}),0)
  const back=await login(uid,b,pc)
  assert.equal((await alerts()).length,3)
  console.log('PASS scoped remote logout, no cross-owner or self-target deletion, new alert after remote logout')

  const target=(await list(back.token)).find(item=>item.current)
  await call('usages/sessions',{token:outsider,status:403})
  await force(outsider,target.id,403)
  await force(root,target.id,400,'unsafe free text')
  await force(root,(await list(root))[0].id,409)
  const adminList=(await call('usages/sessions?employee=E-99',{token:root})).data.sessions
  assert.equal(adminList.length,2)
  assert(adminList.every(d=>d.account.id===owner && d.account.empId===profile.empId))
  assert(!JSON.stringify(adminList).includes(uid))
  await force(root,target.id)
  await status(back.token,401)
  await status(a.token,204)
  const log=await db.usageLog.findFirstOrThrow({where:{userId:owner,action:'ADMIN_SESSION_REVOKE'}})
  assert.equal(log.actorUserId,(await auth.verifyToken(root)).bindingId)
  assert.deepEqual(JSON.parse(log.details),{publicId:target.id,reason:'reported'})
  console.log('PASS admin-only search, reason validation, forced logout and audit attribution')

  const c=await login(uid)
  const all=await call('sessions/logout-all',{token:a.token,method:'POST',status:204})
  assert.match(all.cookies[0],/^__Host-ehr=;/)
  await status(a.token,401)
  await status(c.token,401)
  await status(outsider,204)
  await status(root,204)
  assert.equal(await db.loginDevice.count({where:{bindingId:owner}}),0)
  assert.equal(await db.loginSession.count({where:{bindingId:owner}}),0)
  assert.deepEqual(await db.pushDevice.findUnique({where:{id:push.id}}),push)
  assert.deepEqual(await db.userBinding.findUnique({where:{id:owner}}),oldBinding)
  assert.deepEqual(await db.delegation.findUnique({where:{id:grant.id}}),grant)
  assert.deepEqual(await db.scheduledTask.findUnique({where:{id:job.id}}),job)
  console.log('PASS account-wide logout includes current, preserves other accounts, binding, legacy delegation and pending job')

  // Same browser after all-device logout must trigger a warning. A later local
  // logout keeps recognition for this account only, until the 90-day limit.
  const beforeReturn=(await alerts()).length
  const again=await login(uid,a)
  assert.equal((await alerts()).length,beforeReturn+1)
  await call('logout',{...again,method:'POST',status:204})
  const known=await login(uid,{key:again.key})
  assert.equal((await alerts()).length,beforeReturn+1)
  const stale=new Date(Date.now()-91*86400000)
  await db.loginDevice.updateMany({where:{bindingId:owner},data:{lastLoginAt:stale}})
  await call('logout',{...known,method:'POST',status:204})
  await auth.cleanupSessions()
  assert.equal(await db.loginDevice.count({where:{bindingId:owner}}),0)
  const renewed=await login(uid,{key:known.key})
  assert.equal((await alerts()).length,beforeReturn+2)
  const {jti}=await auth.verifyToken(renewed.token)
  await db.loginSession.update({where:{id:jti},data:{lastSeenAt:stale}})
  await status(renewed.token,204)
  assert((await db.loginSession.findUniqueOrThrow({where:{id:jti}})).lastSeenAt>stale)
  const legacy=expiresAt=>({id:randomUUID(),bindingId:owner,expiresAt})
  await db.loginSession.createMany({data:[legacy(stale),...Array.from({length:20},()=>legacy(new Date(Date.now()+300000)))]})
  const one=(await call('sessions?page=1',renewed)).data
  const two=(await call('sessions?page=2',renewed)).data
  assert.equal(one.sessions.length,20)
  assert(one.hasMore&&!two.hasMore)
  assert.equal(two.sessions.length,1)
  assert.equal(new Set([...one.sessions,...two.sessions].map(row=>row.id)).size,21)
  await call('sessions?page=0',{...renewed,status:400})
  console.log('PASS preserved push subscription, local logout recognition, 90-day cleanup, activity timestamp and active-only pagination')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(server)server.close()
  await db.$disconnect()
})
