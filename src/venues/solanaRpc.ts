import {
  ACCOUNT_DISCRIMINANTS,
  decodeTrader,
  getPhoenixTraderSubaccountAddress,
  type Authority,
} from "@ellipsis-labs/rise";
import { address, getBase58Decoder, type Blockhash } from "@solana/kit";

/** Calovan / Flare production Jupiter Worker origin (proxies Solana RPC + Ultra holdings). */
export const CALOVAN_JUPITER_WORKER_URL = "https://jupiter.mcxross.xyz";

/** Calovan's primary Solana mainnet JSON-RPC proxy (matches PhoenixConfig.DEFAULT_SOLANA_RPC_PROXY). */
export const DEFAULT_SOLANA_RPC_URL = `${CALOVAN_JUPITER_WORKER_URL}/rpc/v1`;

/** Secondary public mainnet RPC used only if the primary proxy hits transient 429/5xx cooldown. */
export const FALLBACK_SOLANA_RPC_URL = "https://solana-rpc.publicnode.com";

export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const LAMPORTS_PER_SOL = 1_000_000_000;
const ENDPOINT_COOLDOWN_MS = 30_000;

/**
 * Fixed header size of a Phoenix `Trader` PDA account (`account:trader`), matching
 * Calovan's `PhoenixTraderAccountCodec.kt` and `@ellipsis-labs/rise/src/accounts/Trader/codec.ts`:
 * - 0..8: `ACCOUNT_DISCRIMINANTS.TRADER`
 * - 120..152: `positionAuthority` (32-byte pubkey)
 */
export const PHOENIX_TRADER_HEADER_SLICE_BYTES = 156;
const PHOENIX_TRADER_POSITION_AUTHORITY_OFFSET = 120;

interface JsonRpcResponse<T> {
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: {
      logs?: string[];
      err?: unknown;
    };
  };
}

const endpointCooldownUntil = new Map<string, number>();

export function resetSolanaRpcCooldowns(): void {
  endpointCooldownUntil.clear();
}

export function resolveSolanaRpcUrl(customRpcUrl?: string): string {
  const trimmed = (customRpcUrl ?? "").trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return DEFAULT_SOLANA_RPC_URL;
}

/**
 * Builds the ordered Solana mainnet RPC failover list matching Calovan's `SolanaRpcClient`:
 * 1. Optional user-supplied custom RPC URL (if configured)
 * 2. Calovan's Worker RPC proxy (`https://jupiter.mcxross.xyz/rpc/v1`)
 * 3. PublicNode mainnet RPC fallback (`https://solana-rpc.publicnode.com`)
 */
export function resolveSolanaRpcEndpoints(customRpcUrl?: string): string[] {
  const list: string[] = [];
  const trimmed = (customRpcUrl ?? "").trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    list.push(trimmed);
  }
  list.push(DEFAULT_SOLANA_RPC_URL, FALLBACK_SOLANA_RPC_URL);
  return Array.from(new Set(list));
}

function orderHealthyEndpoints(endpoints: string[]): string[] {
  const now = Date.now();
  const active: string[] = [];
  const cooling: Array<{ url: string; until: number }> = [];
  for (const url of endpoints) {
    const until = endpointCooldownUntil.get(url);
    if (until === undefined || until <= now) {
      endpointCooldownUntil.delete(url);
      active.push(url);
    } else {
      cooling.push({ url, until });
    }
  }
  cooling.sort((a, b) => a.until - b.until);
  return [...active, ...cooling.map((c) => c.url)];
}

function markEndpointCooldown(url: string): void {
  endpointCooldownUntil.set(url, Date.now() + ENDPOINT_COOLDOWN_MS);
}

function isRetryableRpcError(code: number | undefined, message: string | undefined): boolean {
  if (code === -32005 || code === 429 || (typeof code === "number" && code <= -32097)) {
    return true;
  }
  const lower = (message ?? "").toLowerCase();
  return (
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("forbidden") ||
    lower.includes("unavailable")
  );
}

async function executeRpcOnce<T>(
  endpoint: string,
  method: string,
  params: unknown[],
): Promise<{ ok: true; result: T } | { ok: false; retryable: boolean; error: Error }> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
    });
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      error: new Error(
        err instanceof Error ? err.message : `Solana RPC ${method} network error.`,
      ),
    };
  }

  const text = await response.text().catch(() => "");

  if (response.status === 403 || response.status === 429 || response.status >= 500) {
    return {
      ok: false,
      retryable: true,
      error: new Error(`Solana RPC ${method} HTTP ${response.status}.`),
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      retryable: false,
      error: new Error(`Solana RPC ${method} HTTP ${response.status}.`),
    };
  }

  let payload: JsonRpcResponse<T>;
  try {
    payload = JSON.parse(text) as JsonRpcResponse<T>;
  } catch {
    return {
      ok: false,
      retryable: true,
      error: new Error(`Solana RPC ${method} returned invalid JSON.`),
    };
  }

  if (payload.error) {
    const logs = payload.error.data?.logs;
    const hint =
      Array.isArray(logs) && logs.length > 0
        ? ` (${logs[logs.length - 1]?.slice(0, 120)})`
        : "";
    const msg = `${payload.error.message || `Solana RPC ${method} failed.`}${hint}`;
    return {
      ok: false,
      retryable: isRetryableRpcError(payload.error.code, payload.error.message),
      error: new Error(msg),
    };
  }

  if (payload.result === undefined) {
    return {
      ok: false,
      retryable: false,
      error: new Error(`Solana RPC ${method} returned empty result.`),
    };
  }

  return { ok: true, result: payload.result };
}

/**
 * Calls an idempotent Solana JSON-RPC read method with per-endpoint cooldown failover
 * across Calovan's Worker RPC proxy and backup mainnet nodes (mirrors Calovan's `SolanaRpcClient`).
 */
export async function solanaRpcRead<T>(
  method: string,
  params: unknown[],
  customRpcUrl?: string,
): Promise<T> {
  const endpoints = orderHealthyEndpoints(resolveSolanaRpcEndpoints(customRpcUrl));
  let lastError: Error | null = null;

  for (const endpoint of endpoints) {
    const outcome = await executeRpcOnce<T>(endpoint, method, params);
    if (outcome.ok) return outcome.result;
    lastError = outcome.error;
    if (!outcome.retryable) throw outcome.error;
    markEndpointCooldown(endpoint);
  }

  throw lastError ?? new Error(`All Solana RPC endpoints failed for ${method}.`);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function fetchLatestBlockhash(customRpcUrl?: string): Promise<{
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}> {
  const result = await solanaRpcRead<{
    value: { blockhash: string; lastValidBlockHeight: number | string };
  }>("getLatestBlockhash", [{ commitment: "confirmed" }], customRpcUrl);

  return {
    blockhash: result.value.blockhash as Blockhash,
    lastValidBlockHeight: BigInt(result.value.lastValidBlockHeight),
  };
}

/**
 * Dispatches a signed transaction once against the highest-priority healthy RPC endpoint
 * (never double-broadcasts across nodes on ambiguous transport timeouts).
 */
export async function sendSignedWireTransaction(
  signedTransactionBase64: string,
  customRpcUrl?: string,
  options: { skipPreflight?: boolean } = {},
): Promise<string> {
  const endpoints = orderHealthyEndpoints(resolveSolanaRpcEndpoints(customRpcUrl));
  const primary = endpoints[0];
  const outcome = await executeRpcOnce<string>(primary, "sendTransaction", [
    signedTransactionBase64,
    {
      encoding: "base64",
      skipPreflight: options.skipPreflight ?? false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    },
  ]);
  if (!outcome.ok) {
    if (outcome.retryable) markEndpointCooldown(primary);
    throw outcome.error;
  }
  return outcome.result;
}

interface CalovanHoldingsResponse {
  amount?: string;
  uiAmount?: number;
  uiAmountString?: string;
  tokens?: Record<
    string,
    Array<{
      uiAmount?: number;
      uiAmountString?: string;
    }>
  >;
}

/**
 * Fetches SOL & USDC balances via Calovan's Jupiter Worker `/ultra/v1/holdings/:wallet` endpoint
 * first (single fast request, zero Solana RPC quota cost), falling back to JSON-RPC failover.
 */
export async function fetchSolAndUsdcBalances(
  ownerPubkey: string,
  customRpcUrl?: string,
): Promise<{ solBalance: number; usdcBalance: number }> {
  const hasCustomRpc = Boolean((customRpcUrl ?? "").trim());
  if (!hasCustomRpc) {
    try {
      const holdingsRes = await fetch(
        `${CALOVAN_JUPITER_WORKER_URL}/ultra/v1/holdings/${encodeURIComponent(ownerPubkey)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
        },
      );
      if (holdingsRes.ok) {
        const data = (await holdingsRes.json()) as CalovanHoldingsResponse;
        const solRaw =
          typeof data.uiAmount === "number"
            ? data.uiAmount
            : Number(data.uiAmountString ?? 0);
        let usdcTotal = 0;
        const usdcAccounts = data.tokens?.[SOLANA_USDC_MINT] ?? [];
        for (const acct of usdcAccounts) {
          const val =
            typeof acct.uiAmount === "number"
              ? acct.uiAmount
              : Number(acct.uiAmountString ?? 0);
          if (Number.isFinite(val)) usdcTotal += val;
        }
        return {
          solBalance: Number((Number.isFinite(solRaw) ? solRaw : 0).toFixed(6)),
          usdcBalance: Number(usdcTotal.toFixed(6)),
        };
      }
    } catch {
      // Fall through to JSON-RPC failover chain below
    }
  }

  const [balanceRes, tokenRes] = await Promise.all([
    solanaRpcRead<{ value: number }>(
      "getBalance",
      [ownerPubkey, { commitment: "confirmed" }],
      customRpcUrl,
    ),
    solanaRpcRead<{
      value: Array<{
        account?: {
          data?: {
            parsed?: {
              info?: {
                tokenAmount?: {
                  uiAmount?: number | null;
                  uiAmountString?: string;
                };
              };
            };
          };
        };
      }>;
    }>(
      "getTokenAccountsByOwner",
      [
        ownerPubkey,
        { mint: SOLANA_USDC_MINT },
        { encoding: "jsonParsed", commitment: "confirmed" },
      ],
      customRpcUrl,
    ),
  ]);

  const solBalance = (balanceRes.value ?? 0) / LAMPORTS_PER_SOL;
  let usdcBalance = 0;
  for (const acct of tokenRes.value ?? []) {
    const tokenAmount = acct.account?.data?.parsed?.info?.tokenAmount;
    const val =
      typeof tokenAmount?.uiAmount === "number"
        ? tokenAmount.uiAmount
        : Number(tokenAmount?.uiAmountString ?? 0);
    if (Number.isFinite(val)) usdcBalance += val;
  }

  return {
    solBalance: Number(solBalance.toFixed(6)),
    usdcBalance: Number(usdcBalance.toFixed(6)),
  };
}

export async function fetchAccountExists(
  accountPubkey: string,
  customRpcUrl?: string,
): Promise<boolean> {
  const result = await solanaRpcRead<{ value: unknown | null }>(
    "getAccountInfo",
    [
      accountPubkey,
      {
        encoding: "base64",
        dataSlice: { offset: 0, length: 0 },
        commitment: "confirmed",
      },
    ],
    customRpcUrl,
  );
  return result.value !== null;
}

/**
 * Decodes `positionAuthority` from a 156-byte sliced (or full) Phoenix `Trader` PDA account,
 * matching Calovan's `PhoenixTraderAccountCodec.kt` (`0..8` discriminant, `120..152` pubkey).
 */
export function decodePhoenixTraderPositionAuthority(bytes: Uint8Array): string {
  if (bytes.byteLength < PHOENIX_TRADER_POSITION_AUTHORITY_OFFSET + 32) {
    throw new Error(
      `Phoenix Trader header too short (${bytes.byteLength} bytes, expected >= ${PHOENIX_TRADER_HEADER_SLICE_BYTES}).`,
    );
  }
  const disc = ACCOUNT_DISCRIMINANTS.TRADER;
  for (let i = 0; i < disc.length; i++) {
    if (bytes[i] !== disc[i]) {
      throw new Error("Invalid Phoenix Trader account discriminant.");
    }
  }
  if (bytes.byteLength > PHOENIX_TRADER_HEADER_SLICE_BYTES) {
    try {
      return String(decodeTrader(bytes).positionAuthority);
    } catch {
      // Fall through to direct fixed-header pubkey slice
    }
  }
  const pubkeyBytes = bytes.slice(
    PHOENIX_TRADER_POSITION_AUTHORITY_OFFSET,
    PHOENIX_TRADER_POSITION_AUTHORITY_OFFSET + 32,
  );
  return String(getBase58Decoder().decode(pubkeyBytes));
}

export interface PhoenixOnChainDelegationStatus {
  traderAccount: string;
  traderAccountExists: boolean;
  currentPositionAuthority: string | null;
  isDelegatedToExpectedKey: boolean;
}

/**
 * Reads the first 156 header bytes of the trader's on-chain Phoenix `Trader` PDA
 * (`traderPdaIndex=0, subaccountIndex=0`) via Calovan's RPC failover chain and extracts `positionAuthority`.
 */
export async function fetchPhoenixOnChainDelegation(
  ownerPubkey: string,
  expectedDelegatePubkey: string | null,
  customRpcUrl?: string,
): Promise<PhoenixOnChainDelegationStatus> {
  const traderAccount = String(
    await getPhoenixTraderSubaccountAddress({
      authority: address(ownerPubkey) as Authority,
      traderPdaIndex: 0,
      subaccountIndex: 0,
    }),
  );

  const accountRes = await solanaRpcRead<{
    value: { data?: [string, string] | null } | null;
  }>(
    "getAccountInfo",
    [
      traderAccount,
      {
        encoding: "base64",
        dataSlice: { offset: 0, length: PHOENIX_TRADER_HEADER_SLICE_BYTES },
        commitment: "confirmed",
      },
    ],
    customRpcUrl,
  );

  const encoded = accountRes.value?.data;
  if (!encoded || encoded[1] !== "base64" || !encoded[0]) {
    return {
      traderAccount,
      traderAccountExists: false,
      currentPositionAuthority: null,
      isDelegatedToExpectedKey: false,
    };
  }

  const currentPositionAuthority = decodePhoenixTraderPositionAuthority(
    base64ToBytes(encoded[0]),
  );
  const isDelegatedToExpectedKey =
    Boolean(expectedDelegatePubkey) && currentPositionAuthority === expectedDelegatePubkey;

  return {
    traderAccount,
    traderAccountExists: true,
    currentPositionAuthority,
    isDelegatedToExpectedKey,
  };
}
