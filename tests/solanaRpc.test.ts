import { ACCOUNT_DISCRIMINANTS } from "@ellipsis-labs/rise";
import { getBase58Encoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CALOVAN_JUPITER_WORKER_URL,
  decodePhoenixTraderPositionAuthority,
  DEFAULT_SOLANA_RPC_URL,
  FALLBACK_SOLANA_RPC_URL,
  fetchSolAndUsdcBalances,
  PHOENIX_TRADER_HEADER_SLICE_BYTES,
  resetSolanaRpcCooldowns,
  resolveSolanaRpcEndpoints,
  SOLANA_USDC_MINT,
  solanaRpcRead,
} from "../src/venues/solanaRpc";

describe("solanaRpc (Calovan backend RPC proxy, failover cooldown, holdings, sliced trader header)", () => {
  beforeEach(() => {
    resetSolanaRpcCooldowns();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses Calovan's jupiter.mcxross.xyz/rpc/v1 as primary default with custom RPC override and publicnode failover", () => {
    expect(DEFAULT_SOLANA_RPC_URL).toBe("https://jupiter.mcxross.xyz/rpc/v1");
    expect(resolveSolanaRpcEndpoints()).toEqual([
      DEFAULT_SOLANA_RPC_URL,
      FALLBACK_SOLANA_RPC_URL,
    ]);
    expect(resolveSolanaRpcEndpoints("https://my-helius.example.com/")).toEqual([
      "https://my-helius.example.com",
      DEFAULT_SOLANA_RPC_URL,
      FALLBACK_SOLANA_RPC_URL,
    ]);
  });

  it("fails over automatically on HTTP 403 or JSON-RPC -32005 rate limit to the next healthy node", async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url === DEFAULT_SOLANA_RPC_URL) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32005, message: "Rate limit exceeded" },
            id: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", result: { value: 42 }, id: 1 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await solanaRpcRead<{ value: number }>("getBalance", ["Wallet111"]);
    expect(result.value).toBe(42);
    expect(calledUrls).toEqual([DEFAULT_SOLANA_RPC_URL, FALLBACK_SOLANA_RPC_URL]);

    // Second call skips the cooled-down primary directly to the healthy node
    calledUrls.length = 0;
    const second = await solanaRpcRead<{ value: number }>("getBalance", ["Wallet111"]);
    expect(second.value).toBe(42);
    expect(calledUrls).toEqual([FALLBACK_SOLANA_RPC_URL]);
  });

  it("reads SOL & USDC balances via Calovan's Jupiter Worker /ultra/v1/holdings endpoint first", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      expect(url).toBe(
        `${CALOVAN_JUPITER_WORKER_URL}/ultra/v1/holdings/9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM`,
      );
      return new Response(
        JSON.stringify({
          uiAmount: 0.425,
          tokens: {
            [SOLANA_USDC_MINT]: [{ uiAmount: 18.75 }, { uiAmount: 1.25 }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const balances = await fetchSolAndUsdcBalances(
      "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(balances.solBalance).toBe(0.425);
    expect(balances.usdcBalance).toBe(20);
  });

  it("decodes positionAuthority from a 156-byte sliced Phoenix Trader PDA header", () => {
    const expectedAuth = "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi";
    const slice = new Uint8Array(PHOENIX_TRADER_HEADER_SLICE_BYTES);
    slice.set(ACCOUNT_DISCRIMINANTS.TRADER, 0);
    slice.set(new Uint8Array(getBase58Encoder().encode(expectedAuth)), 120);

    expect(decodePhoenixTraderPositionAuthority(slice)).toBe(expectedAuth);

    const badDisc = new Uint8Array(PHOENIX_TRADER_HEADER_SLICE_BYTES);
    expect(() => decodePhoenixTraderPositionAuthority(badDisc)).toThrow(/discriminant/i);
  });
});
