import { describe, expect, it } from "vitest";
import { phoenixSiteAdapter } from "../src/venues/phoenix/phoenixAdapter";
import {
  detectPhoenixTradeCallout,
  isValidSolanaAddress,
  mapPhoenixSubaccountsToPositions,
  toSyncedRoomPosition,
  type PhoenixMarketMeta,
} from "../src/venues/phoenix/phoenixApi";

describe("phoenixSiteAdapter & phoenixApi", () => {
  it("matches phoenix.trade URLs and parses/builds live and legacy market routes", () => {
    expect(phoenixSiteAdapter.matchesUrl("https://www.phoenix.trade/SOL")).toBe(true);
    expect(phoenixSiteAdapter.matchesUrl("https://www.phoenix.trade/markets/SOL")).toBe(true);
    expect(phoenixSiteAdapter.matchesUrl("https://drift.trade/markets/SOL")).toBe(false);

    expect(phoenixSiteAdapter.parseMarketFromUrl("https://www.phoenix.trade/SOL")).toEqual({
      venueId: "phoenix",
      venueDisplayName: "Phoenix",
      marketId: "SOL",
      marketSymbol: "SOL",
      url: "https://www.phoenix.trade/SOL",
    });

    expect(phoenixSiteAdapter.parseMarketFromUrl("https://www.phoenix.trade/markets/BTC")).toEqual({
      venueId: "phoenix",
      venueDisplayName: "Phoenix",
      marketId: "BTC",
      marketSymbol: "BTC",
      url: "https://www.phoenix.trade/markets/BTC",
    });

    // Non-market navigation routes should return null
    expect(phoenixSiteAdapter.parseMarketFromUrl("https://www.phoenix.trade/markets")).toBeNull();
    expect(phoenixSiteAdapter.parseMarketFromUrl("https://www.phoenix.trade/portfolio")).toBeNull();
    expect(phoenixSiteAdapter.parseMarketFromUrl("https://www.phoenix.trade/rewards")).toBeNull();

    expect(phoenixSiteAdapter.buildMarketUrl("SOL-PERP", "2XWXNU")).toBe(
      "https://www.phoenix.trade/SOL?calovanRoom=2XWXNU",
    );
  });

  it("maps Phoenix traderState snapshots to SyncedRoomPosition and detects open/close callouts", () => {
    const markets = new Map<string, PhoenixMarketMeta>([
      [
        "SOL",
        {
          symbol: "SOL",
          assetId: 0,
          marketStatus: "active",
          tickSize: 100,
          baseLotsDecimals: 2,
          maxLeverage: 20,
          assetClass: "crypto",
        },
      ],
    ]);

    const mapped = mapPhoenixSubaccountsToPositions(
      [
        {
          subaccountIndex: 0,
          margin: {
            positions: {
              SOL: {
                positionValue: { ui: "1864.00" },
                positionInitialMargin: { ui: "186.40" },
                liquidationPrice: { ui: "170.50" },
              },
            },
          },
          positions: [
            {
              symbol: "SOL",
              basePositionLots: "1000",
              basePositionUnits: "10",
              entryPriceUsd: "186.40",
            },
          ],
        },
      ],
      markets,
      { SOL: 190.128 },
    );

    const solPos = mapped.get("SOL");
    expect(solPos).toBeDefined();
    expect(solPos?.isLong).toBe(true);
    expect(solPos?.leverage).toBe(10);
    expect(solPos?.roePercent).toBeCloseTo(20, 1);

    const hiddenPayload = toSyncedRoomPosition(solPos!, "alice:1", 42, true);
    expect(hiddenPayload.sizeLabel).toBeUndefined();
    const visiblePayload = toSyncedRoomPosition(solPos!, "alice:1", 42, false);
    expect(visiblePayload.sizeLabel).toContain("SOL");

    const openCallout = detectPhoenixTradeCallout(undefined, solPos, 186.4);
    expect(openCallout?.action).toBe("opened");
    expect(openCallout?.isLong).toBe(true);

    const closeCallout = detectPhoenixTradeCallout(solPos, undefined, 195.72);
    expect(closeCallout?.action).toBe("closed");
    expect(closeCallout?.pnlPercent).toBeCloseTo(50, 1);
  });

  it("prefills Phoenix Radix order form and auto-expands TP/SL without clicking submit", async () => {
    document.body.innerHTML = `
      <div role="tabpanel">
        <div role="tablist">
          <button role="tab" id="tab-market">Market</button>
          <button role="tab" id="tab-limit">Limit</button>
        </div>
        <div role="radiogroup">
          <button role="radio" aria-checked="true" id="btn-long">Long/Buy</button>
          <button role="radio" aria-checked="false" id="btn-short">Short/Sell</button>
        </div>
        <div>
          <label for="limit-price-in">Limit Price</label>
          <input id="limit-price-in" type="text" placeholder="0" />
        </div>
        <div>
          <button role="checkbox" aria-checked="false" id="chk-tpsl">Take Profit / Stop Loss</button>
        </div>
        <div id="tpsl-slot"></div>
        <button id="btn-submit">Start Trading</button>
      </div>
    `;
    let submitted = false;
    document.getElementById("btn-submit")?.addEventListener("click", () => {
      submitted = true;
    });
    const tpslBtn = document.getElementById("chk-tpsl")!;
    tpslBtn.addEventListener("click", () => {
      tpslBtn.setAttribute("aria-checked", "true");
      document.getElementById("tpsl-slot")!.innerHTML = `
        <div>
          <label for="tp-in">TP Price</label><input id="tp-in" type="text" placeholder="0" />
          <label for="gain-in">Gain</label><input id="gain-in" type="text" placeholder="0" />
          <label for="sl-in">SL Price</label><input id="sl-in" type="text" placeholder="0" />
          <label for="loss-in">Loss</label><input id="loss-in" type="text" placeholder="0" />
        </div>
      `;
    });

    const res = await phoenixSiteAdapter.prefillOrderForm({
      marketId: "SOL",
      isLong: true,
      entryPrice: 186.4,
      targetPrice: 195.2,
      stopPrice: 181.9,
    });

    expect(submitted).toBe(false);
    expect(res.appliedFields).toContain("Long");
    expect((document.getElementById("limit-price-in") as HTMLInputElement).value).toBe("186.40");
    expect((document.getElementById("tp-in") as HTMLInputElement).value).toBe("195.20");
    expect((document.getElementById("sl-in") as HTMLInputElement).value).toBe("181.90");
    // Gain/Loss sibling inputs must stay untouched
    expect((document.getElementById("gain-in") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("loss-in") as HTMLInputElement).value).toBe("");
  });

  it("validates Solana base58 public keys", () => {
    expect(isValidSolanaAddress("11111111111111111111111111111111")).toBe(true);
    expect(isValidSolanaAddress("not-a-wallet")).toBe(false);
  });

  it("fills order size and enforces autoSubmit safety (rejects Start Trading, clicks Place Order)", async () => {
    // Disconnected state: only Start Trading CTA exists -> must NOT click it
    document.body.innerHTML = `
      <div role="tabpanel">
        <div role="tablist">
          <button role="tab">Market</button>
          <button role="tab">Limit</button>
        </div>
        <div role="radiogroup">
          <button role="radio">Long/Buy</button>
          <button role="radio">Short/Sell</button>
        </div>
        <label for="order-size-input">Order Size</label>
        <input id="order-size-input" type="text" />
        <button id="cta">Start Trading</button>
      </div>
    `;
    let ctaClicks = 0;
    document.getElementById("cta")?.addEventListener("click", () => {
      ctaClicks++;
    });

    const disconnectedRes = await phoenixSiteAdapter.prefillOrderForm({
      marketId: "SOL",
      isLong: false,
      orderType: "market",
      size: "2.5",
      autoSubmit: true,
    });
    expect((document.getElementById("order-size-input") as HTMLInputElement).value).toBe("2.5");
    expect(disconnectedRes.submitted).toBe(false);
    expect(ctaClicks).toBe(0);

    // Connected state: real Place Market Short CTA exists -> clicks safely when autoSubmit=true
    document.getElementById("cta")!.textContent = "Place Market Short";
    const connectedRes = await phoenixSiteAdapter.prefillOrderForm({
      marketId: "SOL",
      isLong: false,
      orderType: "market",
      size: "2.5",
      autoSubmit: true,
    });
    expect(connectedRes.submitted).toBe(true);
    expect(ctaClicks).toBe(1);
  });
});
