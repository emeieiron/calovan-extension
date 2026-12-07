import type { OrderPrefillRequest, OrderPrefillResult } from "../../shared/extensionMessages";
import { normalizeBaseSymbol } from "../../shared/roomReducer";
import type { SiteMarketContext, SiteVenueAdapter } from "../types";

const PHOENIX_HOSTS = new Set(["www.phoenix.trade", "phoenix.trade"]);

const NON_MARKET_SEGMENTS = new Set([
  "markets",
  "portfolio",
  "rewards",
  "leaderboard",
  "trade",
  "terms",
  "privacy",
  "docs",
  "static",
  "api",
  "_next",
]);

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
  if (proto?.set) {
    proto.set.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function findControlByText(
  patterns: RegExp[],
  selector = "button, [role='tab'], [role='radio']",
  root: ParentNode = document,
): HTMLElement | null {
  const controls = Array.from(root.querySelectorAll<HTMLElement>(selector));
  for (const pat of patterns) {
    const match = controls.find((el) => {
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") {
        return false;
      }
      const txt = (el.textContent ?? "").trim();
      return txt.length > 0 && txt.length <= 36 && pat.test(txt);
    });
    if (match) return match;
  }
  return null;
}

function findCheckboxByLabel(patterns: RegExp[]): HTMLElement | null {
  const checkboxes = Array.from(
    document.querySelectorAll<HTMLElement>("button[role='checkbox'], input[type='checkbox']"),
  );
  for (const el of checkboxes) {
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") {
      continue;
    }
    const id = el.id ?? "";
    const aria = el.getAttribute("aria-label") ?? "";
    let labelText = "";
    if (id) {
      const lbl = document.querySelector<HTMLLabelElement>(`label[for="${escapeCssAttr(id)}"]`);
      labelText = lbl?.textContent ?? "";
    }
    const nearText = el.closest("label, div")?.textContent?.slice(0, 80) ?? "";
    const combined = `${aria} ${labelText} ${nearText}`;
    if (patterns.some((p) => p.test(combined))) {
      return el;
    }
  }
  return null;
}

function isCheckboxChecked(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute("aria-checked") === "true" || el.dataset.state === "checked";
}

function escapeCssAttr(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function findLabeledInput(patterns: RegExp[]): HTMLInputElement | null {
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("input")).filter(
    (input) => !input.disabled && input.type !== "hidden" && input.type !== "checkbox",
  );

  // Pass 1: exact explicit label / aria-label / name / placeholder match (prevents matching sibling inputs in a shared row)
  for (const pat of patterns) {
    for (const input of inputs) {
      const aria = input.getAttribute("aria-label") ?? "";
      const placeholder = input.placeholder ?? "";
      const name = input.name ?? "";
      const id = input.id ?? "";
      let labelText = "";
      if (id) {
        const lbl = document.querySelector<HTMLLabelElement>(`label[for="${escapeCssAttr(id)}"]`);
        labelText = lbl?.textContent?.trim() ?? "";
      }
      const explicit = `${labelText} ${aria} ${name} ${placeholder}`.trim();
      if (explicit && pat.test(explicit)) {
        return input;
      }
    }
  }

  // Pass 2: fallback to nearest label/div container text
  for (const pat of patterns) {
    for (const input of inputs) {
      const containerText = input.closest("label, div")?.textContent?.slice(0, 80) ?? "";
      if (pat.test(containerText)) {
        return input;
      }
    }
  }

  return null;
}

function formatInputPrice(price: number): string {
  const decimals = Math.abs(price) >= 100 ? 2 : Math.abs(price) >= 1 ? 3 : 4;
  return price.toFixed(decimals);
}

export const phoenixSiteAdapter: SiteVenueAdapter = {
  venueId: "phoenix",
  displayName: "Phoenix",

  matchesUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return PHOENIX_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  },

  parseMarketFromUrl(url: string): SiteMarketContext | null {
    try {
      const parsed = new URL(url);
      if (!PHOENIX_HOSTS.has(parsed.hostname.toLowerCase())) return null;
      const segments = parsed.pathname.split("/").filter(Boolean);
      let rawMarket: string | null = null;
      if (segments.length >= 2 && segments[0].toLowerCase() === "markets") {
        // Legacy /markets/<SYMBOL> route
        rawMarket = decodeURIComponent(segments[1]);
      } else if (segments.length === 1 && !NON_MARKET_SEGMENTS.has(segments[0].toLowerCase())) {
        // Live phoenix.trade/<SYMBOL> route (e.g. https://www.phoenix.trade/SOL)
        rawMarket = decodeURIComponent(segments[0]);
      }
      if (!rawMarket) return null;
      const normalized = normalizeBaseSymbol(rawMarket);
      if (!normalized || !/^[A-Z0-9._-]{1,20}$/.test(normalized)) return null;
      return {
        venueId: "phoenix",
        venueDisplayName: "Phoenix",
        marketId: normalized,
        marketSymbol: normalized,
        url: parsed.href,
      };
    } catch {
      return null;
    }
  },

  buildMarketUrl(marketSymbol: string, roomCode?: string): string {
    const symbol = normalizeBaseSymbol(marketSymbol) || "SOL";
    const base = `https://www.phoenix.trade/${encodeURIComponent(symbol)}`;
    return roomCode ? `${base}?calovanRoom=${encodeURIComponent(roomCode)}` : base;
  },

  findChartAnchorElement(): HTMLElement | null {
    // 1. Prefer Phoenix's TradingView iframe container
    const tvIframe = document.querySelector<HTMLIFrameElement>(
      'iframe[id*="tradingview"], iframe[src*="tradingview"], iframe[title*="Financial Chart"]',
    );
    if (tvIframe) {
      const wrapper = tvIframe.parentElement;
      if (wrapper && wrapper.getBoundingClientRect().width >= 300) {
        return wrapper;
      }
      return tvIframe;
    }
    // 2. Fallback: largest canvas container on the left/center of the market page
    const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas"));
    let best: HTMLElement | null = null;
    let bestArea = 0;
    for (const c of canvases) {
      if (c.closest("#calovan-room-root")) continue;
      const rect = c.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (rect.width >= 320 && rect.height >= 220 && area > bestArea) {
        bestArea = area;
        best = c.parentElement ?? c;
      }
    }
    return best;
  },

  async prefillOrderForm(request: OrderPrefillRequest): Promise<OrderPrefillResult> {
    const appliedFields: string[] = [];
    const missingFields: string[] = [];
    const orderType = request.orderType ?? (request.entryPrice ? "limit" : "market");
    const parts: string[] = [
      `${request.isLong ? "LONG" : "SHORT"} ${normalizeBaseSymbol(request.marketId)} (${orderType.toUpperCase()})`,
    ];
    if (request.size) parts.push(`Size ${request.size}`);
    if (orderType === "limit" && request.entryPrice) {
      parts.push(`Entry ${formatInputPrice(request.entryPrice)}`);
    }
    if (request.targetPrice) parts.push(`TP ${formatInputPrice(request.targetPrice)}`);
    if (request.stopPrice) parts.push(`SL ${formatInputPrice(request.stopPrice)}`);
    const fallbackCopyText = parts.join(" · ");

    // 1. Order Type tab (Market vs Limit)
    const tabBtn = findControlByText(
      orderType === "limit" ? [/^limit$/i] : [/^market$/i],
      "button[role='tab'], [role='tab'], button",
    );
    if (tabBtn) {
      tabBtn.click();
      await new Promise((r) => setTimeout(r, 45));
      appliedFields.push(orderType === "limit" ? "Limit" : "Market");
    }

    // 2. Direction (Long/Buy vs Short/Sell radio/button)
    const dirBtn = findControlByText(
      request.isLong
        ? [/^long\s*\/\s*buy$/i, /^long$/i, /^buy\s*\/?\s*long$/i, /^buy$/i]
        : [/^short\s*\/\s*sell$/i, /^short$/i, /^sell\s*\/?\s*short$/i, /^sell$/i],
    );
    if (dirBtn) {
      dirBtn.click();
      appliedFields.push(request.isLong ? "Long" : "Short");
    } else {
      missingFields.push("Direction");
    }

    // 3. Limit Price input when Limit order & entry price specified
    if (orderType === "limit" && request.entryPrice && Number.isFinite(request.entryPrice)) {
      const priceInput = findLabeledInput([/\blimit\s*price\b/i, /^price$/i]);
      if (priceInput) {
        setReactInputValue(priceInput, formatInputPrice(request.entryPrice));
        appliedFields.push(`Entry $${formatInputPrice(request.entryPrice)}`);
      } else {
        missingFields.push(`Entry $${formatInputPrice(request.entryPrice)}`);
      }
    }

    // 4. Order Size input (Phoenix uses id="order-size-input" with label "Order Size")
    const cleanSize = request.size?.trim();
    if (cleanSize && Number(cleanSize) > 0) {
      const sizeInput =
        document.querySelector<HTMLInputElement>("#order-size-input") ??
        findLabeledInput([/\border\s*size\b/i, /\bsize\b/i, /\bamount\b/i]);
      if (sizeInput && !sizeInput.disabled) {
        setReactInputValue(sizeInput, cleanSize);
        appliedFields.push(`Size ${cleanSize}`);
      } else {
        missingFields.push(`Size ${cleanSize}`);
      }
    }

    // 5. Auto-expand Phoenix's "Take Profit / Stop Loss" checkbox if TP or SL is requested
    const wantsTp = Boolean(request.targetPrice && Number.isFinite(request.targetPrice));
    const wantsSl = Boolean(request.stopPrice && Number.isFinite(request.stopPrice));
    if (wantsTp || wantsSl) {
      const tpSlCheckbox = findCheckboxByLabel([/take\s*profit\s*\/\s*stop\s*loss/i, /\btp\s*\/\s*sl\b/i]);
      if (tpSlCheckbox && !isCheckboxChecked(tpSlCheckbox)) {
        tpSlCheckbox.click();
        await new Promise((r) => setTimeout(r, 55));
      }
    }

    if (wantsTp && request.targetPrice !== undefined) {
      const tpInput = findLabeledInput([/\btp\s*price\b/i, /\btake\s*profit\b/i, /\btp\b/i]);
      if (tpInput) {
        setReactInputValue(tpInput, formatInputPrice(request.targetPrice));
        appliedFields.push(`TP $${formatInputPrice(request.targetPrice)}`);
      } else {
        missingFields.push(`TP $${formatInputPrice(request.targetPrice)}`);
      }
    }

    if (wantsSl && request.stopPrice !== undefined) {
      const slInput = findLabeledInput([/\bsl\s*price\b/i, /\bstop\s*loss\b/i, /\bsl\b/i]);
      if (slInput) {
        setReactInputValue(slInput, formatInputPrice(request.stopPrice));
        appliedFields.push(`SL $${formatInputPrice(request.stopPrice)}`);
      } else {
        missingFields.push(`SL $${formatInputPrice(request.stopPrice)}`);
      }
    }

    // 6. Optional explicit remote execute (only when user explicitly confirms in PiP)
    let submitted = false;
    let submitNote: string | undefined;
    if (request.autoSubmit) {
      await new Promise((r) => setTimeout(r, 60));
      const ticketRoot =
        document.querySelector<HTMLElement>('[role="tabpanel"]') ?? document.body;
      const buttons = Array.from(ticketRoot.querySelectorAll<HTMLButtonElement>("button"));
      const blockedRe = /start\s*trading|connect|deposit|withdraw|sign\s*in|enable|unlock|faucet|insufficient|enter/i;
      const actionRe = /^(place|submit|confirm|open|buy|sell|long|short)\b/i;

      const submitBtn = buttons.find((b) => {
        if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
        const role = b.getAttribute("role");
        if (role === "tab" || role === "radio" || role === "checkbox" || role === "combobox") {
          return false;
        }
        const txt = (b.textContent ?? "").trim();
        if (!txt || txt.length > 48) return false;
        if (blockedRe.test(txt)) return false;
        return actionRe.test(txt);
      });

      if (submitBtn) {
        submitBtn.click();
        submitted = true;
        submitNote = `Sent "${(submitBtn.textContent ?? "Order").trim()}" to Phoenix`;
      } else {
        submitNote = "Staged on Phoenix — connect wallet or enter valid size on Phoenix tab to submit.";
      }
    }

    return { appliedFields, missingFields, fallbackCopyText, submitted, submitNote };
  },
};
