// Isolated container only. Real game + ops daemon + stdio relay, fresh accounts and loopback clients.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { lab, assert, sleep, until, room, watch, say } from '../../tests/assurance/harness.mjs'

assert.deepEqual(readdirSync('/sys/class/net'), ['lo'])
assert(!existsSync('/run/fmm-ops/console.sock'))
const f = await lab({ healthSecs: 5 })
delete f.env.FMM_METRICS
const cli = resolve('ops/fmm-ops')
const config = join(f.root, 'ops.json')
const state = join(f.root, 'ops')
const user = process.getuid()
writeFileSync(config, JSON.stringify({game:f.bin, db:f.file, state, logs:join(f.log,'game'), systemd:false, peers:{[user]:'admin'}}), {mode:0o600})
const daemon = spawn('python3', ['-I',cli,'--manage',config], {stdio:['ignore','ignore','inherit']})
let panel, timer, seq=0
let bytes=0, points=0
const events=[], pending=new Map()
const close = (child) => {
  if (child && child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
}
function connect() {
  const child=spawn('python3',['-I',cli,'--console'],{stdio:['pipe','pipe','inherit']})
  createInterface({input:child.stdout}).on('line',line=>{
    const msg=JSON.parse(line)
    if(msg.event){
      events.push(msg)
      if(msg.event==='delta'){ bytes+=Buffer.byteLength(line)+1; points++ }
    }else pending.get(msg.id)?.(msg)
  })
  return child
}
async function rpc(op,args={},ok=true){
  const id=++seq
  const result=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('RPC timed out: '+op)),12000)
    pending.set(id,m=>{clearTimeout(timeout); pending.delete(id);resolve(m)})
    panel.stdin.write(JSON.stringify({op,args,id})+'\n')
  })
  assert.equal(result.ok,ok,'unexpected result for '+op+' '+(result.error||''))
  return result.result
}
const write = (op,args={},ok=true) => rpc(op,{...args,confirm:true},ok)
try{
  await until(()=>existsSync('/run/fmm-ops/console.sock'),'daemon ready')
  panel=connect()
  assert.equal((await rpc('overview')).state,'unavailable')
  await write('account',{action:'add',account:'notcreated',name:'访客'},false)
  assert(!existsSync(f.file))
  for(let i=0;i<6;i++) f.add(i)
  await f.start()
  await until(async()=>{await sleep(350);return (await rpc('overview')).state==='healthy'},'guard health')
  assert.equal(statSync(f.file+'.ops.sock').mode & 0o777, 0o600)
  const initial=await rpc('overview')
  assert(initial.host.io.dbBytes>0 && 'nicDrops' in initial.sample)
  assert.equal(initial.sample.controls.login,true)
  assert.equal(initial.sample.distribution.mahjong[0],0)
  assert.equal((await rpc('subscribe',{interval:2})).interval,2)
  await rpc('protect',{mode:'5'},false)
  await rpc('subscribe',{interval:0},false)
  await write('controls',{capacity:101},false)
  await write('controls',{capacity:40})
  await write('controls',{fireworks:false})
  await write('controls',{fireworks:true})
  await write('protect',{mode:'1'})
  await until(async()=>{await sleep(500);return (await rpc('overview')).sample.level===1},'level 1')
  await write('protect',{mode:'auto'})
  await write('recover')
  const guest='temporary99'
  const password=(await write('account',{action:'add',account:guest,name:'临时访客'})).password
  assert(password?.length>=8)
  const search=async()=> (await rpc('accounts',{query:guest})).items[0]
  const id=(await search()).id
  await write('account',{action:'grant',account:guest,perk:'cow'})
  assert.deepEqual((await search()).perks,['cow'])
  await write('account',{action:'revoke',account:guest,perk:'cow'})
  assert.deepEqual((await search()).perks,[])
  assert.notEqual(password,(await write('account',{action:'reset',account:guest})).password)
  const priorBan=await write('ban',{id,minutes:1})
  assert.equal((await search()).enabled,false)
  assert((await search()).bannedUntil>Date.now())
  assert.equal((await search()).banId,priorBan.job)
  await sleep(1050)
  await write('account',{action:'disable',account:guest})
  assert.equal((await search()).bannedUntil,null)
  await write('unban',{id,job:priorBan.job},false)
  assert.equal((await search()).enabled,false)
  assert(!(await rpc('jobs')).items.some(j=>j.id===priorBan.job))
  await write('account',{action:'enable',account:guest})
  await sleep(1050)
  const nextBan=await write('ban',{id,minutes:2})
  await write('unban',{id,job:priorBan.job},false)
  await write('unban',{id,job:nextBan.job})
  assert.equal((await search()).enabled,true)
  const [a,b,c,d,v,u]=await Promise.all([0,1,2,3,4,5].map(n=>f.play(n)))
  timer=setInterval(()=>{for(const p of f.clients) p.send({type:'ping',ts:808})},3000)
  const roster=(await rpc('players')).items
  assert.equal(roster.length,6)
  const target=roster.find(p=>p.name==='旅者5')
  const detail=await rpc('player',{id:target.id})
  assert('outfit' in detail && 'progress' in detail)
  await write('kick',{id:target.id,generation:target.generation+99},false)
  await write('broadcast',{text:'定向通知',player:target.id})
  await until(()=>u.messages.find(m=>m.message==='定向通知'),'direct notice')
  assert(!a.messages.some(m=>m.message==='定向通知'))
  await write('broadcast',{text:'这是定时公告',at:Date.now()+1300})
  await until(()=>a.messages.find(m=>m.message==='这是定时公告'),'scheduled notice')
  const task=await write('maintenance',{minutes:5})
  assert((await rpc('jobs')).items.some(j=>j.id===task.id))
  await write('cancel',{id:task.id})
  await write('kick',{id:target.id,generation:target.generation})
  await until(()=>!f.clients.has(u),'session revoked')
  await f.rejected(u.session)
  const log=await rpc('logs',{player:target.id,limit:20})
  assert(log.items.some(r=>r.event==='login.ok'))
  assert(log.items.every(r=>r.message.includes('player='+target.id)))
  assert(!f.hasTestSecret(JSON.stringify(log)))
  await write('controls',{capacity:2},false)
  for(const game of ['mahjong','doudizhu','property','snow']){
    const ref=await room(game,game==='snow'?[a,b,c,d]:[a,b])
    if(game==='mahjong'){
      await write('controls',{spectate:false})
      say(v,'arcade','enter',{...ref,watch:true})
      await sleep(350)
      assert(!v.table)
      await write('controls',{spectate:true})
      await sleep(700)
    }
    await watch(v,ref)
    const inspect=async()=> (await rpc('rooms')).items.find(r=>r.game===game && r.id===ref.key)
    const summary=await inspect()
    assert(summary.active && summary.players>=2 && summary.viewers===1)
    assert(!('hand' in summary) && !('code' in summary))
    const seated=(await rpc('players')).items.filter(p=>p.game===game)
    assert(seated.some(p=>p.watch && p.scores==null))
    assert(seated.filter(p=>!p.watch).length>=2)
    assert(seated.filter(p=>!p.watch).every(p=>Number.isInteger(p.scores?.[game])))
    const action=what=>write('room',{game,id:ref.key,action:what})
    await action('pause')
    const frozen=await inspect()
    assert(frozen.paused)
    await sleep(360)
    assert.equal((await inspect()).step,frozen.step)
    await action('resume')
    assert(!(await inspect()).paused)
    await action('void')
    await until(()=>!a.table && !v.table,'dismiss '+game)
    assert(!(await inspect()))
    await sleep(500)
  }
  await write('backup')
  await until(async()=>{await sleep(450);return (await rpc('backups')).items.length>0},'safety snapshot')
  const name=(await rpc('backups')).items[0].name
  assert((await rpc('check',{name})).verified)
  await rpc('check',{name:'../other'},false)
  await write('restore',{name},false)
  const hash=createHash('sha256')
  let digest
  for(let offset=0;;){
    const part=await rpc('backup.read',{name,offset})
    if(!offset) digest=part.sha256
    assert.equal(part.offset,offset)
    const data=Buffer.from(part.data,'base64')
    hash.update(data); offset+=data.length
    if(part.eof){assert.equal(offset,part.size); break}
  }
  assert.equal(digest,hash.digest('hex'))
  const audit=await rpc('audit')
  assert(audit.items.length && !JSON.stringify(audit).includes(guest) && !JSON.stringify(audit).includes(password))
  assert((await rpc('events')).items.length)
  assert((await rpc('logs',{category:'audit'})).items.length)
  assert(events.some(e=>e.event==='sample') && events.some(e=>e.event==='alert'))
  assert(points>=2)
  await write('service',{action:'stop'},false)
  await write('controls',{login:false,rooms:false})
  assert.equal((await rpc('players')).items.length,5)
  await assert.rejects(()=>f.login(5), /HTTP 503/)
  say(a,'mahjong','create',{fill:true,private:false})
  await sleep(450)
  assert.equal((await rpc('rooms')).total,0)
  const session=b.session
  await b.close()
  await until(()=>!f.clients.has(b),'returning player disconnected')
  await f.enter(session)
  assert.equal((await rpc('players')).items.length,5)
  clearInterval(timer)
  await Promise.all([...f.clients].map(c=>c.close()))
  await f.stop()
  await sleep(1250)
  assert.equal((await rpc('overview')).state,'unavailable')
  await write('account',{action:'reset',account:guest},false)
  console.log('OK game ↔ fmm-ops ↔ relay, four games, 6 clients, safety, jobs, backup, average delta bytes',Math.round(bytes/points))
}finally{
  clearInterval(timer)
  close(panel); close(daemon)
  await until(()=>!existsSync('/run/fmm-ops/console.sock'),'daemon stopped')
  await f.clean()
}
