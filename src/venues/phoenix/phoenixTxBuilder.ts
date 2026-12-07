import {
  buildSetComputeUnitLimitIx,
  buildTakeProfitStopLossTriggerOrders,
  createPhoenixClient,
  getPhoenixConditionalOrdersAddress,
  getPhoenixTraderSubaccountAddress,
  orderPriceUsdToTicksWithMarketParams,
  Side,
  symbol as riseSymbolBrand,
  type Authority,
  type ExchangeMarketSnapshot,
  type PhoenixClient,
} from "@ellipsis-labs/rise";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { PHOENIX_API_BASE } from "../../shared/endpoints";
import type { PhoenixPipOrderRequest } from "../../shared/extensionMessages";
import { normalizeBaseSymbol } from "../../shared/roomReducer";
import {
  fetchAccountExists,
  fetchLatestBlockhash,
  resolveSolanaRpcUrl,
} from "../solanaRpc";

const DEFAULT_MARKET_SLIPPAGE_BPS = 150; // 1.5% protective price band for IOC market orders

let cachedClient: { rpcUrl: string; client: PhoenixClient } | null = null;

export function getPhoenixRiseClient(rpcUrl?: string): PhoenixClient {
  const resolvedRpc = resolveSolanaRpcUrl(rpcUrl);
  if (cachedClient && cachedClient.rpcUrl === resolvedRpc) {
    return cachedClient.client;
  }
  const client = createPhoenixClient({
    apiUrl: PHOENIX_API_BASE,
    rpcUrl: resolvedRpc,
    ws: false,
    pdaCache: { maxEntries: 512 },
  });
  cachedClient = { rpcUrl: resolvedRpc, client };
  return client;
}

/**
 * Compiles one or more `@solana/kit` instructions into a base64-encoded unsigned v0 Solana
 * wire transaction ready for either Option 2 local Ed25519 signing or Option 1 Wallet Standard signing.
 */
export function compileUnsignedSolanaTransaction(params: {
  instructions: readonly Instruction[];
  feePayer: string;
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
  computeUnitLimit?: number;
}): string {
  const allIxs: Instruction[] = [];
  if (params.computeUnitLimit && params.computeUnitLimit > 0) {
    allIxs.push(buildSetComputeUnitLimitIx(params.computeUnitLimit));
  }
  allIxs.push(...params.instructions);

  const msg = appendTransactionMessageInstructions(
    allIxs,
    setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: params.blockhash,
        lastValidBlockHeight: params.lastValidBlockHeight,
      },
      setTransactionMessageFeePayer(
        address(params.feePayer),
        createTransactionMessage({ version: 0 }),
      ),
    ),
  );

  return String(getBase64EncodedWireTransaction(compileTransaction(msg)));
}

export function resolveRiseMarketSnapshot(
  client: PhoenixClient,
  rawSymbol: string,
): ExchangeMarketSnapshot {
  const trimmed = rawSymbol.trim();
  const base = normalizeBaseSymbol(trimmed);
  const direct =
    client.exchange.market(trimmed) ??
    client.exchange.market(`${base}-PERP`) ??
    client.exchange.market(base);
  if (direct) return direct;

  const snapshot = client.exchange.snapshot();
  const matched = snapshot.markets.find(
    (m) => normalizeBaseSymbol(m.symbol) === base,
  );
  if (matched) return matched;

  throw new Error(`Phoenix market "${rawSymbol}" was not found in exchange metadata.`);
}

export interface BuiltPhoenixTransaction {
  transactionBase64: string;
  summary: string;
  title: string;
  feePayer: string;
  marketSymbol?: string;
}

/**
 * Builds an unsigned `DelegateTrader` transaction that sets `positionAuthority` on the user's
 * Phoenix Trader PDA (`traderPdaIndex=0, subaccountIndex=0`).
 *
 * - Pass `newPositionAuthority = pipWalletPubkey` to authorize 1-click PiP trading (cannot withdraw funds!).
 * - Pass `newPositionAuthority = ownerWallet` to revoke delegation immediately on-chain.
 */
export async function buildPhoenixDelegateTransaction(params: {
  ownerWallet: string;
  newPositionAuthority: string;
  rpcUrl?: string;
}): Promise<BuiltPhoenixTransaction> {
  const client = getPhoenixRiseClient(params.rpcUrl);
  await client.exchange.ready();

  const ix = await client.ixs.buildDelegateTrader({
    traderWallet: address(params.ownerWallet) as Authority,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
    newPositionAuthority: address(params.newPositionAuthority),
  });

  const { blockhash, lastValidBlockHeight } = await fetchLatestBlockhash(params.rpcUrl);
  const transactionBase64 = compileUnsignedSolanaTransaction({
    instructions: [ix],
    feePayer: params.ownerWallet,
    blockhash,
    lastValidBlockHeight,
    computeUnitLimit: 150_000,
  });

  const isRevoke = params.newPositionAuthority === params.ownerWallet;
  const shortDelegate = `${params.newPositionAuthority.slice(0, 4)}…${params.newPositionAuthority.slice(-4)}`;

  return {
    transactionBase64,
    feePayer: params.ownerWallet,
    title: isRevoke ? "Revoke Phoenix Session Key" : "Authorize Phoenix 1-Click Session Key",
    summary: isRevoke
      ? "Restore Phoenix position authority back to your main wallet."
      : `Delegate Phoenix order placement (trade-only, no withdrawals) to PiP Session Key ${shortDelegate}.`,
  };
}

/**
 * Builds an unsigned Phoenix Perps order transaction (Market or Limit + optional TP/SL triggers)
 * using `@ellipsis-labs/rise`.
 *
 * - Under Option 2: `ownerWallet` is the user's main Phoenix wallet (trader PDA owner),
 *   and `signerWallet` is the delegated PiP Session Key (`positionAuthority` + `feePayer`).
 * - Under Option 1: `ownerWallet === signerWallet` (the user's main browser wallet signs & pays gas).
 */
export async function buildPhoenixPerpOrderTransaction(params: {
  ownerWallet: string;
  signerWallet: string;
  order: PhoenixPipOrderRequest;
  rpcUrl?: string;
}): Promise<BuiltPhoenixTransaction> {
  const { order } = params;
  const sizeNum = Number(order.sizeBase);
  if (!Number.isFinite(sizeNum) || sizeNum <= 0) {
    throw new Error("Enter a valid positive order size.");
  }

  const client = getPhoenixRiseClient(params.rpcUrl);
  await client.exchange.ready();

  const market = resolveRiseMarketSnapshot(client, order.symbol);
  const marketSym = riseSymbolBrand(market.symbol);
  const ownerAddr = address(params.ownerWallet) as Authority;
  const signerAddr = address(params.signerWallet) as Authority;
  const isDelegated = params.signerWallet !== params.ownerWallet;
  const positionAuthority = isDelegated ? signerAddr : undefined;
  const side = order.isLong ? Side.Bid : Side.Ask;

  const instructions: Instruction[] = [];
  let priceDesc = "Market";

  if (order.orderType === "limit") {
    const limitPrice =
      order.limitPriceUsd && Number.isFinite(order.limitPriceUsd) && order.limitPriceUsd > 0
        ? order.limitPriceUsd
        : order.markPriceUsd;
    if (!limitPrice || !Number.isFinite(limitPrice) || limitPrice <= 0) {
      throw new Error("Enter a valid limit price for a Phoenix limit order.");
    }
    const packet = await client.ixs.orderPackets.buildLimitOrderPacket({
      symbol: market.symbol,
      side,
      priceUsd: limitPrice.toString(),
      baseUnits: order.sizeBase.trim(),
    });
    const orderIx = await client.ixs.buildPlaceLimitOrder({
      authority: ownerAddr,
      positionAuthority,
      symbol: marketSym,
      orderPacket: packet,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });
    instructions.push(orderIx);
    priceDesc = `@ $${limitPrice.toFixed(limitPrice >= 100 ? 2 : 3)}`;
  } else {
    const slippageBps = order.slippageBps ?? DEFAULT_MARKET_SLIPPAGE_BPS;
    let priceLimitUsd: string | null = null;
    if (order.markPriceUsd && Number.isFinite(order.markPriceUsd) && order.markPriceUsd > 0) {
      const mult = order.isLong ? 1 + slippageBps / 10_000 : 1 - slippageBps / 10_000;
      const bound = Math.max(0.0001, order.markPriceUsd * mult);
      priceLimitUsd = bound.toFixed(bound >= 100 ? 2 : 4);
    }
    const packet = await client.ixs.orderPackets.buildMarketOrderPacket({
      symbol: market.symbol,
      side,
      baseUnits: order.sizeBase.trim(),
      priceLimitUsd,
      minBaseUnitsToFill: "0",
    });
    const orderIx = await client.ixs.buildPlaceMarketOrder({
      authority: ownerAddr,
      positionAuthority,
      symbol: marketSym,
      orderPacket: packet,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });
    instructions.push(orderIx);
    priceDesc = order.markPriceUsd ? `MKT (~$${order.markPriceUsd.toFixed(2)})` : "MKT";
  }

  // Optional TP / SL position conditional orders bundled atomically in the same transaction
  const hasTp =
    order.takeProfitPrice !== undefined &&
    Number.isFinite(order.takeProfitPrice) &&
    order.takeProfitPrice > 0;
  const hasSl =
    order.stopLossPrice !== undefined &&
    Number.isFinite(order.stopLossPrice) &&
    order.stopLossPrice > 0;

  if (hasTp || hasSl) {
    const marketParams = {
      tickSize: market.tickSize,
      baseLotsDecimals: market.baseLotsDecimals,
    };
    const closeSide = order.isLong ? Side.Ask : Side.Bid;
    const tpTicks = hasTp
      ? orderPriceUsdToTicksWithMarketParams(order.takeProfitPrice!, marketParams, closeSide)
      : null;
    const slTicks = hasSl
      ? orderPriceUsdToTicksWithMarketParams(order.stopLossPrice!, marketParams, closeSide)
      : null;

    const { greaterTriggerOrder, lessTriggerOrder } = buildTakeProfitStopLossTriggerOrders({
      primarySide: side,
      takeProfitPrice: tpTicks,
      stopLossPrice: slTicks,
    });

    const traderAccount = await getPhoenixTraderSubaccountAddress({
      authority: ownerAddr,
      traderPdaIndex: 0,
      subaccountIndex: 0,
    });
    const condOrdersPda = await getPhoenixConditionalOrdersAddress({
      traderAccount,
    });
    const condAccountExists = await fetchAccountExists(String(condOrdersPda), params.rpcUrl);
    if (!condAccountExists) {
      const createCondIx = await client.ixs.buildCreateConditionalOrdersAccount({
        authority: ownerAddr,
        positionAuthority,
        payer: signerAddr,
        traderPdaIndex: 0,
        traderSubaccountIndex: 0,
      });
      instructions.push(createCondIx);
    }

    const condIx = await client.ixs.buildPlacePositionConditionalOrder({
      authority: ownerAddr,
      positionAuthority,
      payer: signerAddr,
      symbol: marketSym,
      greaterTriggerOrder,
      lessTriggerOrder,
      sizePercent: 100,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });
    instructions.push(condIx);
  }

  const { blockhash, lastValidBlockHeight } = await fetchLatestBlockhash(params.rpcUrl);
  const transactionBase64 = compileUnsignedSolanaTransaction({
    instructions,
    feePayer: params.signerWallet,
    blockhash,
    lastValidBlockHeight,
    computeUnitLimit: hasTp || hasSl ? 450_000 : 300_000,
  });

  const baseSym = normalizeBaseSymbol(market.symbol);
  const tpSlSuffix =
    hasTp || hasSl
      ? ` (${[hasTp ? `TP $${order.takeProfitPrice}` : null, hasSl ? `SL $${order.stopLossPrice}` : null]
          .filter(Boolean)
          .join(" · ")})`
      : "";

  return {
    transactionBase64,
    feePayer: params.signerWallet,
    marketSymbol: baseSym,
    title: `Phoenix ${order.isLong ? "LONG" : "SHORT"} ${baseSym}`,
    summary: `${order.isLong ? "LONG" : "SHORT"} ${order.sizeBase.trim()} ${baseSym} ${priceDesc}${tpSlSuffix}`,
  };
}
