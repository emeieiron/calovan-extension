# Calovan Live — Chrome Extension (MV3)

Calovan Live is a Chrome Manifest V3 trading companion built for Solana traders, combining:

- **Perps (`phoenix.trade`):** Intent composer, live WebSocket OHLC candlestick chart, L2 order book, market switcher across all live Phoenix perpetuals, and direct order execution.
- **Predict (Jupiter Predictions):** Fast 5-minute Up/Down crypto rounds plus real-world event markets (`News`, `World`, `Sports`, `Macro`, `Culture`, `Tech`, inline search) with upfront USDC balance gating.
- **Live Rooms:** Synchronized collaborative trading rooms with live chart annotations (native TradingView bridge on `phoenix.trade` + built-in `RoomMiniChart`), verified position sharing, trade callouts, laser pointers, reactions, and Cloudflare RealtimeKit voice rooms.
- **Always-On-Top PiP & Responsive Side Panel:** Adaptive layouts from compact `404px` popup / mini-strip PiP up to multi-column Side Panel trading desk.
- **Passkey 1-Click Session Key:** Local Ed25519 session key protected with WebAuthn Passkey PRF (Touch ID / Face ID / Windows Hello / hardware key) and Phoenix on-chain trade-only delegation (`DelegateTrader` — cannot withdraw funds), with automatic non-custodial Wallet Standard fallback (Phantom / Solflare / Backpack).

---

## Prerequisites

- Node.js `>= 20` and npm
- Google Chrome `>= 120` (for Side Panel, Offscreen API, WebAuthn PRF, and Document Picture-in-Picture)

---

## Development & Verification

```bash
# Install dependencies
npm install

# TypeScript check
npm run typecheck

# Unit test suite (Vitest)
npm test

# Production build -> dist/
npm run build

# Full check (typecheck + test + build)
npm run check

# Regenerate public/icons/icon-*.png (only needed if branding changes)
npm run icons
```

### Loading Unpacked in Chrome

1. Run `npm run build`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.
3. Select the `dist/` directory.
4. Click the Calovan toolbar icon (Popup) or open the Chrome Side Panel; visit `https://www.phoenix.trade/` for the floating Liquid Glass overlay and native TradingView bridge.

---

## Architecture Overview

| Layer | Key Files | Responsibility |
| --- | --- | --- |
| **MV3 Service Worker** | `src/background/serviceWorker.ts`, `senderSecurity.ts`, `pipWalletVault.ts`, `hybridExecutionPolicy.ts` | Persistent state & storage (`chrome.storage.local`/`session`), Passkey vault, Phoenix/Jupiter execution routing, companion signer & auto-PiP orchestration |
| **Offscreen Host** | `src/offscreen/offscreen.ts`, `voiceClient.ts` | Long-lived room & Phoenix WebSocket connections, live mark prices, RealtimeKit audio |
| **UI Surfaces** | `src/popup/`, `src/sidepanel/`, `src/pages/pip.tsx`, `src/pages/passkeyAuth.tsx`, `src/ui/` | Shared React shell (`CalovanAppShell`), `IntentTradePanel`, `PredictPanel`, `RoomPanel`, `SettingsSheet` |
| **Page & Signer Bridges** | `src/content/pageBridge.ts`, `tradingViewBridge.ts`, `signerBridge.ts`, `signerContent.ts` | MAIN-world TradingView & Wallet Standard bridges communicating with isolated content scripts over same-origin `window.postMessage` |
| **Shared Config & Venues** | `src/shared/endpoints.ts`, `encoding.ts`, `storageKeys.ts`, `src/venues/` | Centralized backend URLs, binary/Base58 codecs, Phoenix Rise SDK tx builder, Jupiter Predictions API, Solana RPC failover |

---

## Security Notes

- **Trade-Only Delegation:** Authorizing Phoenix 1-Click sets `positionAuthority` on your Phoenix Trader PDA. The local session key can place/manage orders without popups but **cannot withdraw collateral**.
- **SOL Gas Requirements:**
  - Your **Main Wallet** pays a tiny one-time Solana network fee when authorizing or revoking Phoenix 1-Click permission (and needs an initialized Phoenix trader account).
  - Your **1-Click Session Key** needs `>= 0.001 SOL` to pay Solana network fees on popup-free 1-Click trades; otherwise trades automatically fall back to your browser wallet.
- **Session Isolation:** Unlocked session keys live in `chrome.storage.session` restricted to `TRUSTED_CONTEXTS` with a 60-minute auto-lock TTL. Privileged background messages enforce `chrome.runtime.MessageSender` origin checks.
