import './scripts/net-compat.mjs';
const r = await fetch('https://gamma-api.polymarket.com/events?limit=5&active=true&closed=false');
const j = await r.json();
const events = Array.isArray(j) ? j : j.data || [];
for (const e of events.slice(0,5)) {
  const img = e.image || e.icon;
  let st = 'no-url';
  if (img) {
    try {
      const ir = await fetch(img, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
      st = String(ir.status);
    } catch (err) { st = 'err:' + (err.message||err); }
  }
  console.log(JSON.stringify({ title: (e.title||'').slice(0,40), img: (img||'').slice(0,80), st }));
}
