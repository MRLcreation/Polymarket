import './scripts/net-compat.mjs';
import { readFileSync } from 'fs';
const env = Object.fromEntries(readFileSync('.env','utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')&&l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^[\"']|[\"']$/g,'')]}));
const r = await fetch('http://localhost:8080/api/public/paper-tick', { method:'POST', headers:{ 'content-type':'application/json', 'x-cron-secret': env.CRON_SECRET }, body:'{}' });
const t = await r.text();
console.log('status', r.status);
console.log(t.slice(0,600));
