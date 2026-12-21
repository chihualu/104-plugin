const assert = require('node:assert/strict')
assert.equal(process.env.DATABASE_URL,'postgresql://postgres@127.0.0.1:5432/postgres')
assert.equal(process.env.JWT_SECRET,'test-only')
process.env.NODE_ENV='production'
const db=new (require('@prisma/client').PrismaClient)()
const {AuthService:auth}=require('../src/server/services/auth.service')
const {authenticate}=require('../src/server/middleware/auth.middleware')
const {lineIdentity}=require('../src/server/middleware/lineIdentity')
const {HR104Adapter}=require('../src/server/adapters/hr104.adapter')
HR104Adapter.login=async()=>({token:'mock',cookies:''})
const day=86400, uid='ttl-'+Date.now()
async function request(token,check=false){
  let cookie, accepted=false
  const req={method:'GET',query:{lineUserId:uid},get:()=>undefined,headers:{cookie:'__Host-ehr='+token}}
  const res={cookie(name,value,opts){
    assert.equal(name,'__Host-ehr')
    assert(opts.secure && opts.httpOnly && opts.sameSite==='lax')
    cookie={value,ttl:opts.maxAge/1000}
  }}
  await (check?lineIdentity:authenticate)(req,res,()=>{accepted=true})
  assert(accepted)
  return cookie
}
async function run(){
  const {token}=await auth.bindUser(uid,{groupUBINo:'00000000',companyID:'1',empId:uid,password:'mock'})
  const {jti,iat,exp}=await auth.verifyToken(token)
  assert.equal(exp-iat,7*day)
  const where={id:jti}
  const salaryUntil=new Date((iat+900)*1000)
  await db.loginSession.update({where,data:{salaryUntil}})
  const original=Date
  let now
  global.Date=class extends original {
    constructor(...args){super(...(args.length?args:[now]))}
    static now(){return now}
  }
  const advance=seconds=>{now=(iat+seconds)*1000}
  try {
    advance(6*day-1)
    assert.equal(await request(token),undefined)
    advance(6*day)
    const [a,b]=await Promise.all([request(token,true),request(token)])
    assert.equal(a.ttl,7*day)
    assert.deepEqual(a,b)
    assert.equal((await auth.verifyToken(a.value)).jti,jti)
    advance(7*day)
    await assert.rejects(auth.verifyToken(token,assert.fail))
    let current=a
    for(const d of [12,18,24]){
      advance(d*day)
      current=await request(current.value)
      assert.equal(current.ttl,Math.min(7,30-d)*day)
    }
    const row=await db.loginSession.findUniqueOrThrow({where})
    assert.equal(row.expiresAt.getTime(),(iat+30*day)*1000)
    assert.equal(row.salaryUntil.getTime(),salaryUntil.getTime())
    advance(30*day-1)
    assert.equal(await request(current.value,true),undefined)
    advance(30*day)
    await assert.rejects(auth.verifyToken(current.value,assert.fail))
    advance(29*day)
    await auth.logout(current.value)
    await assert.rejects(auth.verifyToken(current.value,assert.fail))
    console.log('PASS 7d, 24h boundary, concurrent renewal, resume, 30d hard stop, salary isolation and logout')
  } finally { global.Date=original }
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect())
