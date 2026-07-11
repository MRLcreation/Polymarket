import '../scripts/net-compat.mjs';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(readFileSync(join(root,'.env'),'utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')&&l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^[\"']|[\"']$/g,'')]}));
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
// Apply fill_trade paper fix
const sql = readFileSync(join(root,'supabase/migrations/20260710120000_fill_trade_paper_flag.sql'),'utf8');
// Try via rpc exec if exists - else just probe columns
const { data: cols } = await admin.from('wallets').select('id,funder_address,signature_type').limit(1);
console.log('funder cols ok', !!cols || 'maybe missing');
const { error: e1 } = await admin.rpc('fill_trade_and_settle', {
  _order_id: '00000000-0000-0000-0000-000000000001',
  _external_trade_id: 'noop',
  _side: 'BUY', _price: 0.1, _size: 1, _fee_usdc: 0, _token_id: 't', _new_filled: 1, _new_status: 'Filled'
});
console.log('rpc still exists', e1?.message?.slice(0,80));
// paper cash path quick
const email='learner@polyboot.test';
let userId=null;
for(let p=1;p<=5;p++){const {data}=await admin.auth.admin.listUsers({page:p,perPage:200});const f=(data?.users||[]).find(u=>(u.email||'').toLowerCase()===email);if(f){userId=f.id;break;}}
const {data:pw}=await admin.from('wallets').select('id,balance_usdc,label').eq('user_id',userId).eq('paper_mode',true).eq('status','active').order('balance_usdc',{ascending:false}).limit(1).single();
const {data:m}=await admin.from('markets').select('id,clob_token_id_yes').eq('status','Active').not('clob_token_id_yes','is',null).limit(1).maybeSingle();
if(pw&&m){
  const before=Number(pw.balance_usdc);
  const ext='e2e-full-'+Date.now();
  const {data:ord}=await admin.from('orders').insert({wallet_id:pw.id,market_id:m.id,side:'BUY',price:0.4,size:5,status:'Open',external_id:ext,paper:true,token_id:m.clob_token_id_yes,outcome:'YES',amount_usdc:2}).select('id').single();
  const {error:re}=await admin.rpc('fill_trade_and_settle',{_order_id:ord.id,_external_trade_id:ext+'-f',_side:'BUY',_price:0.4,_size:5,_fee_usdc:0,_token_id:m.clob_token_id_yes,_new_filled:5,_new_status:'Filled'});
  const {data:af}=await admin.from('wallets').select('balance_usdc').eq('id',pw.id).single();
  const {data:tr}=await admin.from('trades').select('paper').eq('order_id',ord.id).maybeSingle();
  console.log(JSON.stringify({paperFill:!re,cashBefore:before,cashAfter:Number(af?.balance_usdc),delta:before-Number(af?.balance_usdc),tradePaper:tr?.paper,rpcErr:re?.message||null}));
}
