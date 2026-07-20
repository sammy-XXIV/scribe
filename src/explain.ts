import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { DecodedTx } from "./fetch.js";

const anthropic = new Anthropic();
const MODEL = "claude-sonnet-5";

// Well-known EVM function selectors — cheap deterministic hints for Claude.
const SELECTORS: Record<string, string> = {
  "0xa9059cbb": "ERC-20 transfer",
  "0x095ea7b3": "ERC-20 approve (granting spend permission)",
  "0x23b872dd": "ERC-20 transferFrom (moving someone else's approved tokens)",
  "0x2e1a7d4d": "withdraw",
  "0xd0e30db0": "deposit",
  "0x": "plain native transfer",
};

export const ScribeResultSchema = z.object({
  summary: z.string(), // one plain-English sentence — the "this dude did X" line
  detail: z.string(), // 2-4 sentences of context
  intent: z.string(), // inferred purpose: swap / transfer / approval / mint / drain / deploy / ...
  moved: z.array(z.string()), // human-readable value movements
  riskFlags: z.array(z.string()), // notable/suspicious observations; [] if nothing stands out
  confidence: z.enum(["high", "medium", "low"]),
});
export type ScribeResult = z.infer<typeof ScribeResultSchema>;

const TOOL: Anthropic.Tool = {
  name: "explain_tx",
  description: "Explain a blockchain transaction in plain English, grounded only in the decoded facts.",
  input_schema: {
    type: "object",
    properties: {
      summary: { type: "string" },
      detail: { type: "string" },
      intent: { type: "string" },
      moved: { type: "array", items: { type: "string" } },
      riskFlags: { type: "array", items: { type: "string" } },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
    },
    required: ["summary", "detail", "intent", "moved", "riskFlags", "confidence"],
  },
};

/** Cheap, deterministic flags computed from the single tx before Claude reasons. */
function heuristicFlags(tx: DecodedTx): string[] {
  const flags: string[] = [];
  if (tx.status === "failed") flags.push("Transaction FAILED — no state change took effect (fee still paid).");
  if (tx.methodSelector === "0x095ea7b3")
    flags.push("Grants a token spending approval — approvals let the spender move tokens later; verify the spender.");
  if (tx.transfers.length >= 6)
    flags.push(`High transfer count (${tx.transfers.length}) — likely a swap route, distribution, or batch.`);
  if (tx.to && !tx.toIsContract && tx.transfers.length === 0 && Number(tx.nativeValue) > 0)
    flags.push("Simple wallet-to-wallet native transfer (recipient is not a contract).");
  return flags;
}

function factSheet(tx: DecodedTx): string {
  const selectorHint = tx.methodSelector ? (SELECTORS[tx.methodSelector] ?? `method ${tx.methodSelector}`) : "n/a";
  const transfers =
    tx.transfers.length === 0
      ? "  (none decoded)"
      : tx.transfers
          .map(
            (t) =>
              `  - ${t.amount} ${t.symbol ?? t.token} : ${t.from || "?"} -> ${t.to || "?"}`
          )
          .join("\n");
  return `CHAIN: ${tx.chainLabel}
STATUS: ${tx.status}
TIME: ${tx.timestampIso ?? "unknown"}
FROM: ${tx.from}
TO: ${tx.to ?? "(contract creation / none)"}  ${tx.to ? (tx.toIsContract ? "[contract]" : "[wallet/EOA]") : ""}
NATIVE VALUE: ${tx.nativeValue} ${tx.nativeSymbol}
FEE PAID: ${tx.feePaid} ${tx.nativeSymbol}
METHOD: ${selectorHint}
LOGS/INSTRUCTIONS: ${tx.interactionCount}
TOKEN TRANSFERS:
${transfers}`;
}

function parseTool(message: Anthropic.Message): ScribeResult {
  const block = message.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
  );
  if (!block) throw new Error("model did not return a structured result");
  return ScribeResultSchema.parse(block.input);
}

export async function explainTx(tx: DecodedTx): Promise<ScribeResult & { explorerUrl: string; preFlags: string[] }> {
  const preFlags = heuristicFlags(tx);
  const makeCall = () =>
    anthropic.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: `You are Scribe. You read a single blockchain transaction's DECODED FACTS and explain it to a normal person — what happened, who moved what, and what it likely means. Ground everything ONLY in the facts provided; never invent addresses, amounts, tokens, or events not present. If the data is ambiguous, say so and lower confidence rather than guessing.

Write the "summary" the way a knowledgeable friend would: e.g. "This wallet swapped 2.5 ETH for ~8,400 USDC on a DEX" or "This wallet approved a contract to spend its USDT — approvals can be abused, so make sure the spender is trusted." Infer INTENT from the shape (a native-in + different-token-out pattern is a swap; an approve method is a permission grant; many small outgoing transfers is a distribution/airdrop; etc.). Put anything a user should be cautious about in riskFlags (approvals, failed txns, interactions with unknown contracts, drain-shaped patterns). If nothing stands out, riskFlags is empty. This is analysis of what happened, NOT financial advice — never tell the user to buy, sell, or hold.

Pre-computed flags (already true, fold into your reasoning): ${preFlags.length ? preFlags.join(" | ") : "none"}`,
      tools: [TOOL],
      tool_choice: { type: "tool", name: "explain_tx" },
      messages: [{ role: "user", content: `Decoded transaction facts:\n\n${factSheet(tx)}` }],
    });

  let result: ScribeResult;
  try {
    result = parseTool(await makeCall());
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    result = parseTool(await makeCall());
  }

  // Ensure deterministic flags are always present even if the model omitted them.
  const merged = [...new Set([...preFlags, ...result.riskFlags])];
  return { ...result, riskFlags: merged, explorerUrl: tx.explorerUrl, preFlags };
}
