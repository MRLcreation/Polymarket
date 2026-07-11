// ALPN-less TLS connector for standalone scripts (same workaround as
// src/lib/net-compat.server.ts — this network resets TLS handshakes that
// advertise ALPN toward Cloudflare-fronted Polymarket hosts).
// Usage: import "./net-compat.mjs"; (must be the first import)
import { Agent, RetryAgent, setGlobalDispatcher } from "undici";
import tls from "node:tls";
import net from "node:net";
import https from "node:https";

const noAlpnAgent = new Agent({
  connect(opts, cb) {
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
      },
      () => cb(null, socket),
    );
    socket.setTimeout(15_000, () => socket.destroy(new Error("connect timeout")));
    socket.once("secureConnect", () => socket.setTimeout(0));
    socket.on("error", (err) => cb(err, null));
  },
});

setGlobalDispatcher(new RetryAgent(noAlpnAgent, { maxRetries: 2, minTimeout: 150, maxTimeout: 600 }));

https.globalAgent.options.ALPNProtocols = [];
