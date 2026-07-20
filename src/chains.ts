/**
 * Supported chains. Scribe reads transactions from any of these; payment is
 * always settled separately on X Layer (eip155:196) via x402. Adding a chain
 * is a config entry here, not a code change — the EVM fetch path is generic.
 */
export type ChainKind = "evm" | "svm";

export interface ChainConfig {
  key: string; // canonical id used in the API (e.g. "ethereum")
  label: string;
  kind: ChainKind;
  chainId?: number; // EVM only
  rpcUrls: string[]; // tried in order (viem fallback / manual for Solana)
  nativeSymbol: string;
  nativeDecimals: number;
  explorerTx: string; // prefix; append the hash
}

const envList = (v: string | undefined) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

export const CHAINS: Record<string, ChainConfig> = {
  ethereum: {
    key: "ethereum",
    label: "Ethereum",
    kind: "evm",
    chainId: 1,
    rpcUrls: [
      ...envList(process.env.RPC_ETHEREUM),
      "https://ethereum-rpc.publicnode.com",
      "https://eth.drpc.org",
      "https://rpc.ankr.com/eth",
      "https://cloudflare-eth.com",
    ],
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    explorerTx: "https://etherscan.io/tx/",
  },
  xlayer: {
    key: "xlayer",
    label: "X Layer",
    kind: "evm",
    chainId: 196,
    rpcUrls: [
      ...envList(process.env.RPC_XLAYER),
      "https://rpc.xlayer.tech",
      "https://xlayerrpc.okx.com",
      "https://endpoints.omniatech.io/v1/xlayer/mainnet/public",
    ],
    nativeSymbol: "OKB",
    nativeDecimals: 18,
    explorerTx: "https://www.okx.com/web3/explorer/xlayer/tx/",
  },
  base: {
    key: "base",
    label: "Base",
    kind: "evm",
    chainId: 8453,
    rpcUrls: [
      ...envList(process.env.RPC_BASE),
      "https://base-rpc.publicnode.com",
      "https://mainnet.base.org",
      "https://base.drpc.org",
    ],
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    explorerTx: "https://basescan.org/tx/",
  },
  bsc: {
    key: "bsc",
    label: "BNB Smart Chain",
    kind: "evm",
    chainId: 56,
    rpcUrls: [
      ...envList(process.env.RPC_BSC),
      "https://bsc-rpc.publicnode.com",
      "https://bsc-dataseed.bnbchain.org",
      "https://bsc.drpc.org",
    ],
    nativeSymbol: "BNB",
    nativeDecimals: 18,
    explorerTx: "https://bscscan.com/tx/",
  },
  solana: {
    key: "solana",
    label: "Solana",
    kind: "svm",
    rpcUrls: [
      ...envList(process.env.RPC_SOLANA),
      "https://solana-rpc.publicnode.com",
      "https://api.mainnet-beta.solana.com",
    ],
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    explorerTx: "https://solscan.io/tx/",
  },
};

/** Accept a few friendly aliases so buyers aren't guessing exact keys. */
const ALIASES: Record<string, string> = {
  eth: "ethereum",
  mainnet: "ethereum",
  "eip155:1": "ethereum",
  okx: "xlayer",
  "x-layer": "xlayer",
  "eip155:196": "xlayer",
  "eip155:8453": "base",
  bnb: "bsc",
  binance: "bsc",
  "eip155:56": "bsc",
  sol: "solana",
};

export function resolveChain(input: string): ChainConfig | null {
  const k = input.trim().toLowerCase();
  const key = CHAINS[k] ? k : ALIASES[k];
  return key ? CHAINS[key] : null;
}

export const CHAIN_KEYS = Object.keys(CHAINS);
