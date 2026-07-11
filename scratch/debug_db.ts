import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("Missing SUPABASE_URL or SUPABASE key in env");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

async function check() {
  console.log("Connecting to Supabase:", supabaseUrl);
  
  const { data: positions, error: pErr } = await supabase
    .from('positions')
    .select('*')
    .limit(10);
    
  if (pErr) {
    console.error("Error fetching positions:", pErr);
  } else {
    console.log(`Found ${positions?.length ?? 0} positions:`);
    console.log(JSON.stringify(positions, null, 2));
  }

  const { data: orders, error: oErr } = await supabase
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(10);

  if (oErr) {
    console.error("Error fetching orders:", oErr);
  } else {
    console.log(`Found ${orders?.length ?? 0} orders:`);
    console.log(JSON.stringify(orders?.map(o => ({ id: o.id, status: o.status, side: o.side, outcome: o.outcome, price: o.price, size: o.size, strategy: o.strategy })), null, 2));
  }
}

check();
