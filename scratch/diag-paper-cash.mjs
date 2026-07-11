import '../scripts/net-compat.mjs';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(readFileSync(join(root,'.env'),'utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')&&l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^[\"']|[\"']$/g,'')]}));
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const email = 'learner@polyboot.test';
let userId=null;
for(let p=1;p<=8;p++){const {data}=await admin.auth.admin.listUsers({page:p,perPage:200});const f=(data?.users||[]).find(u=>(u.email||'').toLowerCase()===email);if(f){userId=f.id;break;}if((data?.users||[]).length<200)break;}
const {data:wallets}=await admin.from('wallets').select('id,label,paper_mode,balance_usdc,status').eq('user_id',userId).eq('status','active');
console.log('WALLETS', JSON.stringify(wallets?.map(w=>({id:w.id.slice(0,8),label:w.label,paper:w.paper_mode,cash:Number(w.balance_usdc)}))));
const paperIds=(wallets||[]).filter(w=>w.paper_mode).map(w=>w.id);
const {data:orders}=await admin.from('orders').select('id,side,status,paper,filled,size,price,created_at,outcome').in('wallet_id',paperIds).order('created_at',{ascending:false}).limit(10);
console.log('ORDERS', JSON.stringify(orders,null,2));
const {data:pos}=await admin.from('positions').select('id,quantity,status,outcome,market_id').in('wallet_id',paperIds).eq('status','open').gt('quantity',0).limit(10);
console.log('POS', JSON.stringify(pos,null,2));
// simulate paper buy path
const paper = (wallets||[]).filter(w=>w.paper_mode).sort((a,b)=>Number(b.balance_usdc)-Number(a.balance_usdc))[0];
const cashBefore = Number(paper.balance_usdc);
// get a market from db
const {data:mkt}=await admin.from('markets').select('id,name,clob_token_id_yes,status').eq('status','Active').not('clob_token_id_yes','is',null).limit(1).maybeSingle();
console.log('MARKET', mkt?.id?.slice(0,8), mkt?.name?.slice(0,40));
if(mkt && paper){
  const tokenId = mkt.clob_token_id_yes;
  const externalId = 'diag-paper-'+Date.now();
  const size = 10;
  const price = 0.5;
  const {data:order,error:oErr}=await admin.from('orders').insert({wallet_id:paper.id,market_id:mkt.id,side:'BUY',price,size,status:'Open',external_id:externalId,paper:true,token_id:tokenId,outcome:'YES',amount_usdc:5}).select('id').single();
  console.log('insert order', oErr?.message||order?.id?.slice(0,8));
  if(order){
    const {error:rpcErr}=await admin.rpc('fill_trade_and_settle',{_order_id:order.id,_external_trade_id:externalId+'-1',_side:'BUY',_price:0.5,_size:10,_fee_usdc:0,_token_id:tokenId,_new_filled:10,_new_status:'Filled'});
    console.log('rpc', rpcErr?.message||'ok');
    const {data:w2}=await admin.from('wallets').select('balance_usdc').eq('id',paper.id).single();
    const {data:o2}=await admin.from('orders').select('status,filled').eq('id',order.id).single();
    console.log('cash', cashBefore, '->', Number(w2?.balance_usdc), 'order', o2);
  }
}
