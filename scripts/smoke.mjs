import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] || 'http://localhost:8811').origin;
const host = 'https://portal.example.test';
const secret = () => randomBytes(24).toString('base64url');

async function api(path,{body,token,cookie,status=200}={}) {
  const response = await fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{
    Origin:base,...(body!==undefined&&{'Content-Type':'application/json'}),
    ...(token&&{Authorization:'Bearer '+token}),...(cookie&&{Cookie:cookie}),
  },body:body===undefined?undefined:JSON.stringify(body)});
  const data = await response.json();
  assert.equal(response.status,status,path+' '+JSON.stringify(data));
  return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
}

const credentials={username:'qa-'+Date.now().toString(36),password:secret()};
const owner=(await api('/developer/register',{body:credentials})).cookie;
assert.equal((await api('/developer',{cookie:owner})).data.signedIn,true);
assert.equal((await api('/developer',{cookie:'oai-authenticated-user-id=spoofed'})).data.signedIn,false);
const {data:app}=await api('/developer/apps',{cookie:owner,body:{name:'QA integration',origins:[host]}});
const key=app.apiKey;
const status=id=>api('/v1/sessions/'+id,{token:key}).then(result=>result.data);
const complete=(id,body={},expected=200)=>api('/v1/sessions/'+id+'/complete',{token:key,body,status:expected}).then(result=>result.data);
const pending=()=>api('/v1/submission-requests',{token:key}).then(result=>result.data.requests);

async function active(seat, aiBrowserDomains) {
  const {data:session}=await api('/v1/sessions',{token:key,body:{attemptId:seat,examId:'load',examLabel:'Portal integration test',origin:host,
    candidate:{id:seat,name:'Synthetic '+seat,seat},aiBrowserDomains}});
  const desktop=new URL(session.embedUrl).hash.slice(1);
  let scan;
  for(let count=0;count<3;count++){
    const {data:qr}=await api('/attempt/qr',{token:desktop,body:{}});
    scan=await fetch(qr.pairUrl,{redirect:'manual'});
    if(scan.headers.get('set-cookie'))break;
  }
  const phoneCookie=scan.headers.get('set-cookie').split(';')[0];
  const phoneToken=scan.headers.get('location').split('#')[1];
  await api('/phone/check-in',{cookie:phoneCookie,body:{token:phoneToken,platform:'ios'},status:409});
  const {data:phone}=await api('/phone/check-in',{cookie:phoneCookie,body:{token:phoneToken,platform:'android'}});
  await api('/unlock',{token:desktop,body:{code:phone.code},status:409});
  const credential=secret();
  await api('/companion/pair',{token:credential,body:{ticket:new URL(phone.installUrl).searchParams.get('ticket')}});
  await api('/companion/status',{token:credential,body:{ready:true,protocol:2}});
  const {data:opened}=await api('/unlock',{token:desktop,body:{code:phone.code}});
  assert.equal(opened.state,'in_progress');
  assert.equal(opened.connection.state,'connected');
  assert(opened.connection.checkedInAt && opened.connection.connectedAt && opened.connection.lastSeenAt);
  return {id:session.id,desktop,credential};
}

const silent=await active('TIMEOUT');
const off=await active('STOP');
await api('/companion/status',{token:off.credential,body:{ready:false,protocol:2}});
let ended=await status(off.id);
assert.equal(ended.state,'submission_required');
assert.equal(ended.termination.reason,'companion_disconnected');
assert.equal(ended.connection.state,'lost');
assert(ended.connection.lostAt);
await complete(off.id,{},409);
assert((await pending()).some(row=>row.id===off.id));
ended=await complete(off.id,{submissionId:'host-stop'});
assert.equal(ended.termination.status,'confirmed');
assert.equal(ended.termination.submissionId,'host-stop');
assert.equal((await complete(off.id,{submissionId:'host-stop'})).completedAt,ended.completedAt);
await complete(off.id,{submissionId:'some-other-receipt'},409);
assert(!(await pending()).some(row=>row.id===off.id));
const {data:rejoin}=await api('/companion/status',{token:off.credential,body:{ready:true,protocol:2}});
assert(['ended','finishing'].includes(rejoin.phase));

const native=await active('APP');
await delay(30);
await api('/companion/events',{token:native.credential,body:{openedAt:[Date.now()]}});
ended=await status(native.id);
assert.equal(ended.termination.reason,'chatgpt_app_opened');
assert.equal(ended.chatgpt.count,1);
assert.equal(ended.chatgpt.lastSource,'android_app');
await complete(native.id,{submissionId:'host-app'});

const browser=await active('BROWSER');
const report='/v1/sessions/'+browser.id+'/browser-detections';
await api(report,{token:key,body:{eventId:'browser-open',hostname:'example.com'},status:400});
await api(report,{token:key,body:{eventId:'browser-open',hostname:'chatgpt.com'}});
await api(report,{token:key,body:{eventId:'browser-open',hostname:'chatgpt.com'}});
ended=await status(browser.id);
assert.equal(ended.termination.reason,'chatgpt_website_opened');
assert.equal(ended.chatgpt.count,1);
assert.equal(ended.chatgpt.lastSource,'managed_browser');
await complete(browser.id,{submissionId:'host-browser'});

const ms=(await status(silent.id)).connection.deadlineAt-Date.now();
if(ms>5500){
  await delay(ms-4500);
  const warning=await status(silent.id);
  assert.equal(warning.state,'in_progress');
  assert.equal(warning.connection.state,'at_risk');
}
await delay(Math.max(0,(await status(silent.id)).connection.deadlineAt-Date.now()+200));
const queued=(await pending()).find(row=>row.id===silent.id);
assert(queued,'missed heartbeat was queued without an active widget');
assert.equal(queued.termination.reason,'companion_timeout');
assert.equal(queued.connection.state,'lost');
assert.equal((await complete(silent.id,{submissionId:'host-timeout'})).termination.status,'confirmed');

const {data:overview}=await api('/developer/apps/'+app.app.id+'/sessions',{cookie:owner});
assert.equal(overview.sessions.length,4);
assert.equal(overview.sessions.filter(row=>row.termination?.status==='confirmed').length,4);

for (const [seat,hostname,tool,domains] of [
  ['GEMINI','gemini.google.com','Gemini',undefined],
  ['CUSTOM','assistant.example.edu','assistant.example.edu',['assistant.example.edu']],
]) {
  const session=await active(seat,domains);
  const endpoint='/v1/sessions/'+session.id+'/browser-detections';
  const eventId='ai-'+seat;
  await api(endpoint,{token:key,body:{eventId,hostname:hostname+'.evil.test'},status:400});
  const first=await api(endpoint,{token:key,body:{eventId,hostname}});
  const retry=await api(endpoint,{token:key,body:{eventId,hostname}});
  assert.deepEqual(retry.data.aiDetections,first.data.aiDetections);
  await api(endpoint,{token:key,body:{eventId,hostname:'claude.ai'},status:409});
  const detected=await status(session.id);
  assert.equal(detected.termination.reason,'ai_website_opened');
  assert.equal(detected.chatgpt.count,0);
  assert.deepEqual([detected.aiDetections.count,detected.aiDetections.lastTool,detected.aiDetections.lastHostname],[1,tool,hostname]);
  assert(detected.events.some(event=>event.type==='ai_website_opened'&&event.hostname===hostname));
  await complete(session.id,{submissionId:'host-'+seat});
}
const {data:aiOverview}=await api('/developer/apps/'+app.app.id+'/sessions',{cookie:owner});
assert.equal(aiOverview.sessions.filter(row=>row.aiDetections.count>0).length,4);
await api('/developer/logout',{cookie:owner,body:{}});
assert.equal((await api('/developer',{cookie:owner})).data.signedIn,false);
const login=(await api('/developer/login',{body:credentials})).cookie;
assert.equal((await api('/developer',{cookie:login})).data.signedIn,true);
console.log('PASS portal login, phone lifecycle, legacy ChatGPT and additional AI reports, host receipts and dashboard.');
