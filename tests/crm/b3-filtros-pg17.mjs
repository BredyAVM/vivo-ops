// Disposable local PostgreSQL 17 test cluster only. Adapted from tecnologia/preferencias-b3/db-pg17.mjs.
import { verify,verifyConcurrent } from './b3-filtros-fixture.mjs'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {writeFileSync,unlinkSync,mkdtempSync,existsSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import net from 'node:net'
const lab=join(process.env.TEMP,'vivo-jugadas-pg17-20261229-0654')
const bin=join(lab,'pgsql','bin'),host='127.0.0.1',user='vivo_synthetic_admin'
const {Client}=createRequire(join(lab,'driver','package.json'))('pg')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|systemroot|temp|tmp|windir|comspec|userprofile|appdata|localappdata|systemdrive|username|pathext)$/i.test(k)))
env.PGCLIENTENCODING='UTF8';env.LANG='C';env.PGSSLMODE='disable'
for(const k of Object.keys(process.env))if(/^(PG|SUPABASE|DATABASE_URL)/i.test(k)) delete process.env[k]
const call=(file,args,add={})=>execFileSync(join(bin,file+'.exe'),args,{cwd:lab,windowsHide:true,timeout:60000,env:{...env,...add},encoding:'utf8',stdio:file==='pg_ctl'?'ignore':['ignore','pipe','inherit']})
const version=call('postgres',['--version']).trim()
assert.match(version,/ 17\.12$/)
async function test(name){
 const database='filters_b3'
 const password=randomBytes(32).toString('hex')
 const base=mkdtempSync(join(lab,'filters-b3-')),data=join(base,'data'),key=join(base,'init.key')
 const port=await new Promise((ok,bad)=>{const s=net.createServer();s.on('error',bad);s.listen(0,host,()=>{const p=s.address().port;s.close(()=>ok(p))})})
 const options={host,port,user,password,database,ssl:false,connectionTimeoutMillis:4000,application_name:'vivo-synthetic-'+name}
 const admin=new Client({...options,database:'postgres'}),a=new Client(options),b=new Client(options)
 console.log(name,version,host,port,database)
 let started=false
 try{
  writeFileSync(key,password+'\n',{flag:'wx',mode:0o600})
  try{call('initdb',['-D',data,'-U',user,'--pwfile='+key,'--auth=scram-sha-256','--locale=C','-E','UTF8','--no-sync'])}finally{unlinkSync(key)}
  call('pg_ctl',['-D',data,'-l',join(base,'lab.log'),'-o','-p '+port+' -h 127.0.0.1 -c vivo.synthetic_lab=filters-b3 -c max_connections=14 -c shared_buffers=16MB -c statement_timeout=10000 -c idle_in_transaction_session_timeout=30000 -c timezone=America/Caracas','-w','-t','30','start'])
  started=true
  await admin.connect()
  const {rows:[info]}=await admin.query("select current_setting('data_directory') as path, current_setting('server_version_num')::int as v, current_setting('vivo.synthetic_lab') as lab, host(inet_server_addr()) as host,current_setting('listen_addresses') hosts")
  assert.equal(resolve(info.path).toLowerCase(),resolve(data).toLowerCase());assert.equal(info.lab,'filters-b3');assert.equal(info.host,host);assert.equal(info.hosts,host);assert.equal(info.v,170012)
  await admin.query('create database '+database)

  await a.connect(); await b.connect(); assert.notEqual(a.processID,b.processID)
  await verify({query:(...args)=>a.query(...args),exec:s=>a.query(s)},{test:async (name,fn)=>{const start=performance.now(); await fn(); console.log(name,Math.round(performance.now()-start)+'ms')}})
  const waitBlocked=async()=>{
    for(let i=0;i<100;i++){
      const q=await admin.query('select $1::int=any(pg_blocking_pids($2::int)) as blocked',[a.processID,b.processID])
      if(q.rows[0].blocked)return true
      await new Promise(r=>setTimeout(r,15))
    }
    return false
  }
  await verifyConcurrent(a,b,waitBlocked)
  console.log('Concurrent refusal vs B5 save: P3001 and safe retry with exclusion OK')
 }finally{
   for(const c of [a,b,admin])if(c.processID&&!c._ending)await c.end().catch(()=>{})
   if(started||existsSync(join(data,'postmaster.pid'))){
    call('pg_ctl',['-D',data,'-m','fast','-w','-t','20','stop'])
    assert.ok(!existsSync(join(data,'postmaster.pid')));console.log('STOP',name,port)
   }
 }
}
try { await test('filters-b3') } catch(e) { console.error(e.message,e.where,e.position,e.stack?.slice(0,500)); process.exitCode=1 }
