# Calovan Extension (Calovan Live)

Chrome Manifest V3 trading companion for [Calovan](https://calovan.xyz), bringing Phoenix Perpetuals execution, Jupiter Predictions, Passkey 1-Click trading, Always-On-Top Picture-in-Picture, and cross-venue live voice & chart rooms to desktop Chrome.

## Features

- **Perps (`phoenix.trade`):** Intent trade composer with Slide-to-Confirm, interactive KLineCharts candlesticks, live WebSocket market data, market switcher across all Phoenix perpetuals, and direct non-custodial execution.
- **Predict (Jupiter Predictions):** 5-minute Up/Down crypto rounds and real-world event markets (`Trending`, `World`, `Sports`, `Macro`, `Culture`, `Tech`, plus search), claimable payout management, profile stats, and upfront USDC/SOL gas gating.
- **Cross-Venue Live Rooms:** Collaborative trading rooms synced with Calovan Mobile (`live.calovan.xyz`) featuring bidirectional chart annotations (native TradingView bridge on `phoenix.trade` + draggable KLineCharts overlays), host-venue metadata, verified position sharing, trade callouts, laser pointers, reactions, and Cloudflare RealtimeKit voice audio.
- **Always-On-Top PiP & Side Panel:** Unified `412×532` Picture-in-Picture window (with room-gated Auto-PiP on tab switch/close), compact popup, Chrome Side Panel, and floating overlay HUD on `phoenix.trade`.
- **Hybrid 1-Click + Companion Signer Execution:** Local Ed25519 session key protected with WebAuthn Passkey PRF (Touch ID / Face ID / Windows Hello / security key) and Phoenix on-chain trade-only delegation (`DelegateTrader`), with automatic fallback to non-custodial browser wallets (Phantom / Solflare / Backpack) via open tabs or the hosted signer (`live.calovan.xyz/sign`).

---

## Prerequisites

- Node.js `>= 20` and npm
- Google Chrome `>= 120` (Side Panel, Offscreen API, WebAuthn PRF, Document Picture-in-Picture)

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
4. Click the Calovan toolbar icon (Popup) or open the Chrome Side Panel; visit `https://www.phoenix.trade/` for the floating HUD and native TradingView sync bridge.

---

## Architecture Overview

| Layer | Key Files | Responsibility |
| --- | --- | --- |
| **MV3 Service Worker** | `src/background/serviceWorker.ts`, `senderSecurity.ts`, `pipWalletVault.ts`, `hybridExecutionPolicy.ts` | Persistent state & storage (`chrome.storage.local`/`session`), Passkey PRF vault, Phoenix/Jupiter execution routing, companion signer & Auto-PiP orchestration |
| **Offscreen Host** | `src/offscreen/offscreen.ts`, `voiceClient.ts` | Long-lived room & Phoenix WebSocket streams, live mark prices, RealtimeKit audio |
| **UI Surfaces** | `src/popup/`, `src/sidepanel/`, `src/pages/pip.tsx`, `src/pages/passkeyAuth.tsx`, `src/ui/` | Shared React shell (`CalovanAppShell`), `IntentTradePanel`, `PredictPanel`, `RoomPanel`, `SettingsSheet`, KLineCharts canvas |
| **Page & Signer Bridges** | `src/content/pageBridge.ts`, `tradingViewBridge.ts`, `signerBridge.ts`, `signerContent.ts` | MAIN-world TradingView & Wallet Standard bridges communicating with isolated content scripts over same-origin `window.postMessage` |
| **Shared Config & Venues** | `src/shared/endpoints.ts`, `assetCatalog.ts`, `encoding.ts`, `src/venues/` | Centralized backend endpoints, asset icon catalog, binary/Base58 codecs, Phoenix Rise SDK tx builder, Jupiter Predictions API, Solana RPC failover |

### Backend Endpoints

Centralized in [`src/shared/endpoints.ts`](src/shared/endpoints.ts):

| Service | Host | Purpose |
| --- | --- | --- |
| Live Rooms & Signer | `https://live.calovan.xyz` | Collaborative rooms, RealtimeKit voice tokens, `/sign` companion signer, Passkey fallback RP ID |
| Asset Catalog | `https://markets.calovan.xyz` | Canonical symbol metadata and edge-mirrored CoinGecko icons |
| Jupiter & Solana RPC | `https://jupiter.calovan.xyz` | Jupiter Predictions proxy (`/prediction/v1`), holdings lookup, primary Solana mainnet RPC (`/rpc/v1`) |
| Phoenix Perps | `https://perp-api.phoenix.trade` | Phoenix market data, candles, WebSocket stream |

---

## Security Notes

- **Trade-Only Delegation:** Authorizing Phoenix 1-Click sets `positionAuthority` on your Phoenix Trader PDA. The local session key can place and manage orders without wallet popups but **cannot withdraw collateral**.
- **SOL Gas Requirements:**
  - Your **Main Wallet** pays a tiny one-time Solana network fee when authorizing or revoking Phoenix 1-Click permission (and needs an initialized Phoenix trader account).
  - Your **1-Click Session Key** needs `>= 0.001 SOL` to pay Solana network fees on popup-free 1-Click trades; otherwise trades automatically fall back to your browser wallet.
- **Session Isolation:** Unlocked session keys live in `chrome.storage.session` restricted to `TRUSTED_CONTEXTS` with a 60-minute auto-lock TTL. Privileged background messages enforce `chrome.runtime.MessageSender` origin checks.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
