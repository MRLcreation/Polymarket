import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';

// Parse .env file manually
try {
  const envPath = path.resolve('.env');
  const envContent = fs.readFileSync(envPath, 'utf-8');
  for (const line of envContent.split('\n')) {
    const part = line.trim();
    if (!part || part.startsWith('#')) continue;
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.substring(0, idx).trim();
    let val = part.substring(idx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.substring(1, val.length - 1);
    }
    process.env[key] = val;
  }
} catch (e) {
  console.warn("Could not read .env file:", e.message);
}

const supabaseUrl = process.env.SUPABASE_URL || "https://jvhpjleocxojlxfngxjh.supabase.co";
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("Missing SUPABASE_URL or SUPABASE key in env");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

async function check() {
  console.log("Connecting to Supabase:", supabaseUrl);

  // 1. Fetch wallets
  const { data: wallets, error: wErr } = await supabase
    .from('wallets')
    .select('*');

  if (wErr) {
    console.error("Error fetching wallets:", wErr);
  } else {
    console.log(`Found ${wallets?.length ?? 0} wallets:`);
    console.log(JSON.stringify(wallets?.map(w => ({ id: w.id, label: w.label, status: w.status, paper_mode: w.paper_mode, balance_usdc: w.balance_usdc, user_id: w.user_id })), null, 2));
  }
}

check();
