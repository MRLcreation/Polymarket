// Network compatibility shim (Node only).
//
// This machine's network path resets any TLS handshake that advertises ALPN
// (h2 or http/1.1) toward Cloudflare-fronted hosts such as clob.polymarket.com
// and gamma-api.polymarket.com — curl (no ALPN by default here) gets through,
// while Node's fetch/https (which always offer ALPN) die with ECONNRESET.
//
// Fix: dial TLS ourselves WITHOUT the ALPN extension and hand the socket to
// undici via a custom connector, installed as the global dispatcher so every
// built-in fetch() on the server benefits. Certificate verification stays on
// (tls.connect verifies by default). Axios-based code (@polymarket/clob-client)
// goes through https.globalAgent, so its ALPN list is emptied too.
//
// No-ops outside Node (e.g. edge runtimes) and can be disabled with
// NET_COMPAT_NO_ALPN=0.

let installPromise: Promise<void> | null = null;

export function installNetCompat(): Promise<void> {
  if (installPromise) return installPromise;
  installPromise = (async () => {
    if (typeof process === "undefined" || !process.versions?.node) return;
    if (process.env.NET_COMPAT_NO_ALPN === "0") return;
    try {
      const [{ Agent, RetryAgent, setGlobalDispatcher }, tls, net, https] = await Promise.all([
        import("undici"),
        import("node:tls"),
        import("node:net"),
        import("node:https"),
      ]);

      const noAlpnAgent = new Agent({
        connect(opts, cb) {
          // Plain HTTP (e.g. http://localhost) — ordinary TCP, no TLS.
          if (opts.protocol !== "https:") {
            const socket = net.connect({ host: opts.hostname, port: Number(opts.port) || 80 }, () =>
              cb(null, socket),
            );
            socket.setTimeout(15_000, () => socket.destroy(new Error("connect timeout")));
            socket.once("connect", () => socket.setTimeout(0));
            socket.on("error", (err) => cb(err, null));
            return;
          }
          const socket = tls.connect(
            {
              host: opts.hostname,
              port: Number(opts.port) || 443,
              servername: opts.servername || opts.hostname,
              // No ALPNProtocols → no ALPN extension → middlebox lets us through.
            },
            () => cb(null, socket),
          );
          socket.setTimeout(15_000, () => socket.destroy(new Error("connect timeout")));
          socket.once("secureConnect", () => socket.setTimeout(0));
          socket.on("error", (err) => cb(err, null));
        },
      });

      // The middlebox still resets ~10% of connects — retry idempotent
      // requests (GET etc.) up to twice on connection-level errors.
      setGlobalDispatcher(
        new RetryAgent(noAlpnAgent, {
          maxRetries: 2,
          minTimeout: 150,
          maxTimeout: 600,
        }),
      );

      // Axios / node:https consumers (e.g. @polymarket/clob-client)
      (https.globalAgent.options as { ALPNProtocols?: string[] }).ALPNProtocols = [];

      console.log("[net-compat] ALPN-less TLS connector installed (DPI workaround)");
    } catch (e) {
      console.warn("[net-compat] not installed:", (e as Error).message);
    }
  })();
  return installPromise;
}
