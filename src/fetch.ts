/**
 * Multi-chain transaction reader. Produces one normalized `DecodedTx` shape
 * from any supported chain — the raw, real on-chain facts Scribe reasons over.
 * This is the moat: it reads the actual chain, not a description of it.
 */
import {
  createPublicClient,
  erc20Abi,
  fallback,
  formatUnits,
  getAddress,
  hexToBigInt,
  http,
  type PublicClient,
} from "viem";
import { Connection } from "@solana/web3.js";
import { CHAINS, type ChainConfig } from "./chains.js";

export interface TokenTransfer {
  token: string;
  symbol?: string;
  from: string;
  to: string;
  amount: string; // human units when decimals known, else raw
}

export interface DecodedTx {
  chain: string;
  chainLabel: string;
  hash: string;
  status: "success" | "failed" | "unknown";
  from: string;
  to: string | null;
  toIsContract: boolean;
  nativeValue: string;
  nativeSymbol: string;
  feePaid: string;
  timestampIso: string | null;
  transfers: TokenTransfer[];
  methodSelector: string | null; // first 4 bytes of calldata (EVM)
  interactionCount: number; // log count (EVM) / instruction count (SVM)
  explorerUrl: string;
}

// keccak256("Transfer(address,address,uint256)")
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function topicToAddress(topic: string): string {
  return getAddress(`0x${topic.slice(-40)}`);
}

function evmClient(chain: ChainConfig): PublicClient {
  // fallback() tries each RPC in order — a dead endpoint can't break a chain.
  return createPublicClient({
    transport: fallback(chain.rpcUrls.map((u) => http(u, { timeout: 10_000 }))),
  }) as PublicClient;
}

async function tokenMeta(
  client: PublicClient,
  token: `0x${string}`
): Promise<{ symbol?: string; decimals?: number }> {
  try {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => undefined),
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => undefined),
    ]);
    return { symbol: symbol as string | undefined, decimals: decimals as number | undefined };
  } catch {
    return {};
  }
}

async function fetchEvm(chain: ChainConfig, hash: string): Promise<DecodedTx> {
  const client = evmClient(chain);
  const h = hash as `0x${string}`;
  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash: h }),
    client.getTransactionReceipt({ hash: h }),
  ]);

  const toIsContract = tx.to
    ? await client.getBytecode({ address: tx.to }).then((b) => !!b && b !== "0x").catch(() => false)
    : false;

  // Timestamp from the block.
  let timestampIso: string | null = null;
  try {
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    timestampIso = new Date(Number(block.timestamp) * 1000).toISOString();
  } catch {
    /* best effort */
  }

  // Decode ERC-20 Transfer logs (bounded).
  const transferLogs = receipt.logs
    .filter((l) => l.topics[0]?.toLowerCase() === TRANSFER_TOPIC && l.topics.length === 3)
    .slice(0, 25);
  const uniqueTokens = [...new Set(transferLogs.map((l) => l.address.toLowerCase()))];
  const metaByToken = new Map<string, { symbol?: string; decimals?: number }>();
  await Promise.all(
    uniqueTokens.slice(0, 20).map(async (t) => {
      metaByToken.set(t, await tokenMeta(client, t as `0x${string}`));
    })
  );

  const transfers: TokenTransfer[] = transferLogs.map((l) => {
    const meta = metaByToken.get(l.address.toLowerCase()) ?? {};
    const raw = hexToBigInt(l.data === "0x" ? "0x0" : (l.data as `0x${string}`));
    const amount = meta.decimals != null ? formatUnits(raw, meta.decimals) : raw.toString();
    return {
      token: getAddress(l.address),
      symbol: meta.symbol,
      from: topicToAddress(l.topics[1]!),
      to: topicToAddress(l.topics[2]!),
      amount,
    };
  });

  const feeWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);

  return {
    chain: chain.key,
    chainLabel: chain.label,
    hash,
    status: receipt.status === "success" ? "success" : "failed",
    from: getAddress(tx.from),
    to: tx.to ? getAddress(tx.to) : null,
    toIsContract,
    nativeValue: formatUnits(tx.value, chain.nativeDecimals),
    nativeSymbol: chain.nativeSymbol,
    feePaid: formatUnits(feeWei, chain.nativeDecimals),
    timestampIso,
    transfers,
    methodSelector: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : null,
    interactionCount: receipt.logs.length,
    explorerUrl: chain.explorerTx + hash,
  };
}

async function fetchSolana(chain: ChainConfig, sig: string): Promise<DecodedTx> {
  // Try each RPC in order until one returns the tx.
  let tx = null;
  let lastErr: unknown;
  for (const url of chain.rpcUrls) {
    try {
      const conn = new Connection(url, "confirmed");
      tx = await conn.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0 });
      if (tx) break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!tx) {
    throw new Error(
      lastErr
        ? `could not fetch Solana transaction: ${(lastErr as Error).message}`
        : "transaction not found on Solana (may be too old for these RPCs)"
    );
  }

  const meta = tx.meta;
  const accountKeys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  const feePayer = accountKeys[0] ?? "";

  // Native SOL deltas.
  const transfers: TokenTransfer[] = [];
  if (meta) {
    for (let i = 0; i < accountKeys.length; i++) {
      const delta = (meta.postBalances[i] ?? 0) - (meta.preBalances[i] ?? 0);
      if (delta !== 0 && i !== 0) {
        transfers.push({
          token: "SOL",
          symbol: "SOL",
          from: delta < 0 ? accountKeys[i]! : feePayer,
          to: delta < 0 ? feePayer : accountKeys[i]!,
          amount: (Math.abs(delta) / 1e9).toString(),
        });
      }
    }
    // SPL token balance deltas.
    const pre = new Map((meta.preTokenBalances ?? []).map((b) => [`${b.accountIndex}:${b.mint}`, b]));
    for (const post of meta.postTokenBalances ?? []) {
      const key = `${post.accountIndex}:${post.mint}`;
      const before = pre.get(key);
      const beforeAmt = Number(before?.uiTokenAmount.uiAmount ?? 0);
      const afterAmt = Number(post.uiTokenAmount.uiAmount ?? 0);
      const d = afterAmt - beforeAmt;
      if (d !== 0) {
        transfers.push({
          token: post.mint,
          from: d < 0 ? (post.owner ?? "") : "",
          to: d < 0 ? "" : (post.owner ?? ""),
          amount: Math.abs(d).toString(),
        });
      }
    }
  }

  return {
    chain: chain.key,
    chainLabel: chain.label,
    hash: sig,
    status: meta?.err ? "failed" : "success",
    from: feePayer,
    to: null,
    toIsContract: false,
    nativeValue: "0",
    nativeSymbol: chain.nativeSymbol,
    feePaid: meta ? (meta.fee / 1e9).toString() : "0",
    timestampIso: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    transfers: transfers.slice(0, 25),
    methodSelector: null,
    interactionCount: tx.transaction.message.instructions.length,
    explorerUrl: chain.explorerTx + sig,
  };
}

export async function fetchTx(chain: ChainConfig, hash: string): Promise<DecodedTx> {
  return chain.kind === "svm" ? fetchSolana(chain, hash) : fetchEvm(chain, hash);
}

// Basic input validation before we spend an RPC round-trip.
export function looksLikeHash(chain: ChainConfig, hash: string): boolean {
  if (chain.kind === "evm") return /^0x[0-9a-fA-F]{64}$/.test(hash);
  return /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(hash); // base58 signature
}

export function isKnownToken(): boolean {
  return false; // placeholder for future allowlist enrichment
}

export { CHAINS };
