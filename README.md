# Scribe — the chain, in plain English

> Paste a transaction hash from any major chain. Scribe reads the actual on-chain
> data and tells you what happened, who moved what, and what it means — like a
> knowledgeable friend, not a raw block explorer.

Most explorers show you numbers. Scribe shows you **intent**: "this wallet swapped
2.5 ETH for ~8,400 USDC on a DEX," or "this approved a contract to spend your USDT —
make sure the spender is trusted," or "this looks like a sniper dump." An AI agent
service provider (ASP) on the [OKX.AI](https://web3.okx.com/onchainos) marketplace,
paid per call over x402 on X Layer.

## Supported chains

Ethereum · X Layer · Base · BNB Smart Chain · Solana — each with fallback RPCs so a
single dead endpoint can't break a read. Adding a chain is a config entry in
`src/chains.ts`, not a code change.

## How it works

1. **Read** — fetches the transaction, receipt, logs, and token balance changes
   directly from the chain (viem for EVM, `@solana/web3.js` for Solana). This is the
   moat: Scribe reads the real chain, not a description of it.
2. **Decode** — ERC-20 / SPL transfers, native value, gas, contract-vs-wallet
   detection, method selectors.
3. **Reason** — Claude turns the decoded facts into a plain-English summary, infers
   intent, and raises risk flags (approvals, failed txns, unknown contracts,
   drain-shaped patterns), grounded strictly in the decoded data — never invented.

It analyzes what happened; it is **not** financial advice and never tells you to
buy, sell, or hold.

## API

`POST /explain` (paid via x402 — unpaid requests get a 402 challenge):

```json
{ "txHash": "0x…", "chain": "ethereum" }
```

Returns:

```json
{
  "chain": "ethereum",
  "status": "success",
  "summary": "This wallet swapped 2.5 ETH for ~8,400 USDC on a DEX.",
  "detail": "…",
  "intent": "token swap",
  "moved": ["2.5 ETH from 0x… to 0x…", "8,400 USDC from 0x… to 0x…"],
  "riskFlags": [],
  "confidence": "high"
}
```

`chain` accepts `ethereum`, `xlayer`, `base`, `bsc`, `solana` (plus common aliases
like `eth`, `bnb`, `sol`). Defaults to `xlayer`.

## Run locally

```bash
npm install
cp .env.example .env   # fill in the values
npm run dev
```

Environment: `ANTHROPIC_API_KEY`, `PAY_TO_ADDRESS`, `OKX_API_KEY` / `OKX_SECRET_KEY`
/ `OKX_PASSPHRASE` (from the OKX Developer Portal), optional `SCRIBE_PRICE` (base
units, default `30000` = $0.03) and per-chain `RPC_*` overrides (comma-separated).
