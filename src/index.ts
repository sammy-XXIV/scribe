import express from "express";
import { paymentMiddleware } from "@okxweb3/app-x402-express";
import { accepts, initPayments, resourceServer } from "./payments.js";
import { resolveChain, CHAIN_KEYS } from "./chains.js";
import { fetchTx, looksLikeHash } from "./fetch.js";
import { explainTx } from "./explain.js";

// Process-level guards: a malformed request must never take the service down.
process.on("uncaughtException", (err) => console.error("uncaughtException:", err));
process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));

const app = express();
app.use(express.json());
const PORT = process.env.PORT ?? 3000;

app.get("/health", (_req, res) => {
  res.json({ status: "ok", chains: CHAIN_KEYS });
});

const routes = {
  "POST /explain": {
    accepts,
    description:
      "Read a transaction on any supported chain (ethereum, xlayer, base, bsc, solana) and explain it in plain English — what happened, who moved what, intent, and risk flags.",
    mimeType: "application/json",
  },
};

app.use(paymentMiddleware(routes, resourceServer));

app.post("/explain", async (req, res) => {
  try {
    const { txHash, chain } = req.body as { txHash?: string; chain?: string };
    if (!txHash) {
      res.status(400).json({ error: "txHash is required" });
      return;
    }
    const cfg = resolveChain(chain ?? "xlayer");
    if (!cfg) {
      res.status(400).json({ error: `unknown chain. Supported: ${CHAIN_KEYS.join(", ")}` });
      return;
    }
    if (!looksLikeHash(cfg, txHash)) {
      res.status(400).json({ error: `that doesn't look like a valid ${cfg.label} transaction hash` });
      return;
    }

    const decoded = await fetchTx(cfg, txHash);
    const result = await explainTx(decoded);
    res.json({
      chain: cfg.key,
      txHash,
      status: decoded.status,
      ...result,
    });
  } catch (err) {
    console.error(err);
    const msg = (err as Error).message ?? "unknown error";
    // "not found" is a client-fixable input problem, not a server fault.
    const status = /not found|could not be found|not be found/i.test(msg) ? 404 : 502;
    res.status(status).json({ error: "could not read that transaction", detail: msg });
  }
});

// 405 for non-POST on the paid route, per x402 endpoint convention.
app.get("/explain", (_req, res) => {
  res.set("Allow", "POST").status(405).json({ error: "method not allowed, use POST" });
});

// Catch-all error handler — no thrown error bubbles into an unhandled state.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("route error:", err);
  if (!res.headersSent) res.status(500).json({ error: "internal error" });
});

await initPayments();

app.listen(PORT, () => {
  console.log(`Scribe listening on port ${PORT} — chains: ${CHAIN_KEYS.join(", ")}`);
});
