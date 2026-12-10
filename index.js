import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { ipAddress, waitUntil } from '@vercel/functions';
import worker from './worker/index.js';
import { getDatabase } from './server/database.js';

const app = express();
const port = Number(process.env.PORT || 3000);
const deploymentHost = process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL : process.env.VERCEL_URL;
const canonicalOrigin = process.env.EXAMLINK_ORIGIN || (deploymentHost ? 'https://' + deploymentHost : 'http://localhost:' + port);
const production = Boolean(process.env.VERCEL);
const originByHost = new Map();
if (process.env.VERCEL_ENV === 'production') {
  for (const alias of (process.env.EXAMLINK_ORIGIN_ALIASES || '').split(',').map(value=>value.trim()).filter(Boolean)) {
    const url = new URL(alias);
    if (url.protocol !== 'https:' || url.origin !== alias) throw new Error('Set EXAMLINK_ORIGIN_ALIASES to comma-separated HTTPS origins.');
    originByHost.set(url.host,url.origin);
  }
}
const routesWithDb = path => path.startsWith('/api/') || path.startsWith('/embed/') || path.startsWith('/p/') || path.startsWith('/auth/');

app.disable('x-powered-by');
app.use(async (incoming,outgoing)=>{
  try {
    const origin = originByHost.get(incoming.headers.host?.toLowerCase()) ?? canonicalOrigin;
    const url = new URL(origin);
    const path = incoming.originalUrl;
    const split = path.indexOf('?');
    url.pathname = split < 0 ? path : path.slice(0,split);
    url.search = split < 0 ? '' : path.slice(split);
    const headers = new Headers();
    for (const [name,value] of Object.entries(incoming.headers)) {
      if (value != null) headers.set(name,Array.isArray(value) ? value.join(', ') : value);
    }
    headers.delete('oai-authenticated-user-id');
    headers.delete('cf-connecting-ip');
    if (production) {
      const ip = ipAddress({headers});
      if (ip) headers.set('CF-Connecting-IP',ip);
    } else if (incoming.socket.remoteAddress) {
      headers.set('CF-Connecting-IP',incoming.socket.remoteAddress);
    }
    const method = incoming.method;
    const request = new Request(url,{method,headers,...(!['HEAD','GET'].includes(method) && {body:Readable.toWeb(incoming),duplex:'half'})});
    const response = await worker.fetch(request,{
      ...process.env, EXAMLINK_ORIGIN:origin,
      EXAMLINK_ENABLE_DEMO:production ? '0' : process.env.EXAMLINK_ENABLE_DEMO,
      DB:routesWithDb(url.pathname) ? await getDatabase() : null,
    },{waitUntil:work=>production ? waitUntil(work) : void work.catch(()=>{})});
    outgoing.status(response.status);
    for (const [header,value] of response.headers) if (header!=='set-cookie') outgoing.setHeader(header,value);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) outgoing.setHeader('Set-Cookie',cookies);
    if (!response.body || method==='HEAD') return outgoing.end();
    Readable.fromWeb(response.body).pipe(outgoing);
  } catch (error) {
    outgoing.status(error.status || 503).setHeader('Cache-Control','no-store');
    outgoing.json({error:error.status ? error.message : 'ExamLink could not reach its service. Try again shortly.'});
  }
});

if (!production && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.listen(port,()=>console.log('ExamLink listening on ' + canonicalOrigin));
}

export default app;
