import { readFileSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
const env = Object.fromEntries(readFileSync('.env','utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')&&l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^[\"']|[\"']$/g,'')]}));
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const email = 'learner@polyboot.test';
const pass = 'LearnPoly123!';
let userId=null;
for (let page=1;page<=8;page++){
  const {data} = await admin.auth.admin.listUsers({page, perPage:200});
  const f=(data?.users||[]).find(u=>(u.email||'').toLowerCase()===email);
  if(f){userId=f.id;break;}
  if((data?.users||[]).length<200)break;
}
await admin.auth.admin.updateUserById(userId, { password: pass, email_confirm: true });
const { data: login, error: le } = await user.auth.signInWithPassword({ email, password: pass });
console.log('login', !le, le?.message);
const { data: w1, error: e1 } = await user.from('wallets').select('id,label,status,balance_usdc,address,paper_mode,encrypted_private_key').eq('user_id', userId).eq('status','active').eq('paper_mode', false);
console.log('with key col', e1?.message||null, (w1||[]).map(w=>({label:w.label,hasKey:!!w.encrypted_private_key})));
const { data: w2, error: e2 } = await user.from('wallets').select('id,label,status,balance_usdc,address,paper_mode').eq('user_id', userId).eq('status','active').eq('paper_mode', false);
console.log('without key col', e2?.message||null, (w2||[]).map(w=>({label:w.label,status:w.status,paper:w.paper_mode,cash:w.balance_usdc})));
const { data: wall } = await admin.from('wallets').select('id,label,status,paper_mode,balance_usdc,encrypted_private_key').eq('user_id', userId);
console.log('admin all', (wall||[]).map(w=>({label:w.label,status:w.status,paper:w.paper_mode,hasKey:!!w.encrypted_private_key,cash:w.balance_usdc})));
