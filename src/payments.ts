import { OKXFacilitatorClient } from "@okxweb3/app-x402-core";
import { x402ResourceServer } from "@okxweb3/app-x402-core/server";
import { AggrDeferredEvmScheme } from "@okxweb3/app-x402-evm/deferred/server";
import { ExactEvmScheme } from "@okxweb3/app-x402-evm/exact/server";

function requireEnv(k: string): string {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env: ${k}`);
  return v;
}

// Payment always settles on X Layer, regardless of which chain a tx is read from.
export const NETWORK = (process.env.X402_NETWORK ?? "eip155:196") as `eip155:${string}`;
export const PAY_TO = requireEnv("PAY_TO_ADDRESS");
const ASSET = process.env.X402_ASSET ?? "0x779ded0c9e1022225f8e0630b35a9b54be713736"; // USD₮0

// One flat per-call price. Reading + explaining a tx is one Claude call
// (~$0.005) + free RPC reads → $0.03 keeps a healthy margin at high volume.
export const PRICE_BASE_UNITS = process.env.SCRIBE_PRICE ?? "30000"; // $0.03

function accept(scheme: "exact" | "aggr_deferred") {
  return {
    scheme,
    network: NETWORK,
    payTo: PAY_TO,
    price: { amount: PRICE_BASE_UNITS, asset: ASSET },
    extra: { name: "USD₮0", version: "1" },
  };
}

/** Both accepted payment options — exact (recommended) and batched. */
export const accepts = [accept("exact"), accept("aggr_deferred")];

const facilitator = new OKXFacilitatorClient({
  apiKey: requireEnv("OKX_API_KEY"),
  secretKey: requireEnv("OKX_SECRET_KEY"),
  passphrase: requireEnv("OKX_PASSPHRASE"),
  ...(process.env.OKX_BASE_URL ? { baseUrl: process.env.OKX_BASE_URL } : {}),
});

export const resourceServer = new x402ResourceServer(facilitator)
  .register(NETWORK, new ExactEvmScheme())
  .register(NETWORK, new AggrDeferredEvmScheme());

export async function initPayments(): Promise<void> {
  await resourceServer.initialize();
}
