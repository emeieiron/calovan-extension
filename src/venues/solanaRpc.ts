import {
  decodeTrader,
  getPhoenixTraderSubaccountAddress,
  type Authority,
} from "@ellipsis-labs/rise";
import { address, type Blockhash } from "@solana/kit";

export const DEFAULT_SOLANA_RPC_URL = "https://api.mainnet-beta.solana.com";
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const LAMPORTS_PER_SOL = 1_000_000_000;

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

export function resolveSolanaRpcUrl(customRpcUrl?: string): string {
  const trimmed = (customRpcUrl ?? "").trim();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return DEFAULT_SOLANA_RPC_URL;
}

async function solanaRpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
): Promise<T> {
  const response = await fetch(resolveSolanaRpcUrl(rpcUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });

  if (!response.ok) {
    throw new Error(`Solana RPC ${method} HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as JsonRpcResponse<T>;
  if (payload.error) {
    const logs = payload.error.data?.logs;
    const hint =
      Array.isArray(logs) && logs.length > 0
        ? ` (${logs[logs.length - 1]?.slice(0, 120)})`
        : "";
    throw new Error(`${payload.error.message || `Solana RPC ${method} failed.`}${hint}`);
  }
  if (payload.result === undefined) {
    throw new Error(`Solana RPC ${method} returned empty result.`);
  }
  return payload.result;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function fetchLatestBlockhash(rpcUrl?: string): Promise<{
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}> {
  const result = await solanaRpcCall<{
    value: { blockhash: string; lastValidBlockHeight: number | string };
  }>(resolveSolanaRpcUrl(rpcUrl), "getLatestBlockhash", [{ commitment: "confirmed" }]);

  return {
    blockhash: result.value.blockhash as Blockhash,
    lastValidBlockHeight: BigInt(result.value.lastValidBlockHeight),
  };
}

export async function sendSignedWireTransaction(
  signedTransactionBase64: string,
  rpcUrl?: string,
  options: { skipPreflight?: boolean } = {},
): Promise<string> {
  const sig = await solanaRpcCall<string>(
    resolveSolanaRpcUrl(rpcUrl),
    "sendTransaction",
    [
      signedTransactionBase64,
      {
        encoding: "base64",
        skipPreflight: options.skipPreflight ?? false,
        preflightCommitment: "confirmed",
        maxRetries: 3,
      },
    ],
  );
  return sig;
}

export async function fetchSolAndUsdcBalances(
  ownerPubkey: string,
  rpcUrl?: string,
): Promise<{ solBalance: number; usdcBalance: number }> {
  const url = resolveSolanaRpcUrl(rpcUrl);
  const [balanceRes, tokenRes] = await Promise.all([
    solanaRpcCall<{ value: number }>(url, "getBalance", [
      ownerPubkey,
      { commitment: "confirmed" },
    ]),
    solanaRpcCall<{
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
    }>(url, "getTokenAccountsByOwner", [
      ownerPubkey,
      { mint: SOLANA_USDC_MINT },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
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
  rpcUrl?: string,
): Promise<boolean> {
  const result = await solanaRpcCall<{ value: unknown | null }>(
    resolveSolanaRpcUrl(rpcUrl),
    "getAccountInfo",
    [accountPubkey, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" }],
  );
  return result.value !== null;
}

export interface PhoenixOnChainDelegationStatus {
  traderAccount: string;
  traderAccountExists: boolean;
  currentPositionAuthority: string | null;
  isDelegatedToExpectedKey: boolean;
}

/**
 * Reads the trader's on-chain Phoenix Trader PDA (`traderPdaIndex=0, subaccountIndex=0`)
 * via Solana RPC and decodes `positionAuthority` using `@ellipsis-labs/rise`.
 */
export async function fetchPhoenixOnChainDelegation(
  ownerPubkey: string,
  expectedDelegatePubkey: string | null,
  rpcUrl?: string,
): Promise<PhoenixOnChainDelegationStatus> {
  const traderAccount = String(
    await getPhoenixTraderSubaccountAddress({
      authority: address(ownerPubkey) as Authority,
      traderPdaIndex: 0,
      subaccountIndex: 0,
    }),
  );

  const accountRes = await solanaRpcCall<{
    value: { data?: [string, string] | null } | null;
  }>(resolveSolanaRpcUrl(rpcUrl), "getAccountInfo", [
    traderAccount,
    { encoding: "base64", commitment: "confirmed" },
  ]);

  const encoded = accountRes.value?.data;
  if (!encoded || encoded[1] !== "base64") {
    return {
      traderAccount,
      traderAccountExists: false,
      currentPositionAuthority: null,
      isDelegatedToExpectedKey: false,
    };
  }

  const decoded = decodeTrader(base64ToBytes(encoded[0]));
  const currentPositionAuthority = String(decoded.positionAuthority);
  const isDelegatedToExpectedKey =
    Boolean(expectedDelegatePubkey) && currentPositionAuthority === expectedDelegatePubkey;

  return {
    traderAccount,
    traderAccountExists: true,
    currentPositionAuthority,
    isDelegatedToExpectedKey,
  };
}
