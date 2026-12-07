interface WalletStandardAccount {
  address: string;
  chains?: readonly string[];
}

interface WalletStandardWallet {
  name: string;
  chains?: readonly string[];
  accounts?: readonly WalletStandardAccount[];
  features: Record<string, unknown>;
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function bytesToBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let leadingZeros = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) leadingZeros += "1";
  let encoded = "";
  for (let i = digits.length - 1; i >= 0; i--) encoded += BASE58_ALPHABET[digits[i]];
  return leadingZeros + encoded;
}

/**
 * MAIN-world bridge injected strictly on https://live.mcxross.xyz/sign*.
 * Discovers Solana Wallet Standard providers (Phantom, Solflare, Backpack, etc.)
 * and prompts user-confirmed signing for Option 1 non-custodial PiP trades.
 */
(() => {
  const SOURCE = "calovan-signer-bridge";
  const CONTENT_SOURCE = "calovan-signer-content";

  const walletsByName = new Map<string, WalletStandardWallet>();

  const isSolanaWallet = (w: WalletStandardWallet): boolean =>
    Boolean(
      w.features?.["solana:signTransaction"] ||
        w.features?.["solana:signAndSendTransaction"],
    );

  const publishWallets = () => {
    const names = Array.from(walletsByName.values())
      .filter(isSolanaWallet)
      .map((w) => ({
        name: w.name,
        connectedAddress: w.accounts?.[0]?.address ?? null,
      }));
    window.postMessage({ source: SOURCE, type: "WALLETS_UPDATED", wallets: names }, "*");
  };

  const registerWallet = (...wallets: WalletStandardWallet[]) => {
    for (const w of wallets) {
      if (w && typeof w === "object" && w.name && w.features && isSolanaWallet(w)) {
        walletsByName.set(w.name, w);
      }
    }
    publishWallets();
    return () => {
      for (const w of wallets) {
        if (w?.name) walletsByName.delete(w.name);
      }
      publishWallets();
    };
  };

  window.addEventListener("wallet-standard:register-wallet", (event) => {
    const detail = (
      event as CustomEvent<(api: { register: typeof registerWallet }) => void>
    ).detail;
    if (typeof detail === "function") {
      try {
        detail({ register: registerWallet });
      } catch {}
    }
  });

  try {
    window.dispatchEvent(
      new CustomEvent("wallet-standard:app-ready", {
        detail: { register: registerWallet },
      }),
    );
  } catch {}

  function pickWallet(preferredName?: string): WalletStandardWallet | null {
    const solWallets = Array.from(walletsByName.values()).filter(isSolanaWallet);
    if (preferredName) {
      const exact = solWallets.find((w) => w.name === preferredName);
      if (exact) return exact;
    }
    return solWallets.find((w) => (w.accounts?.length ?? 0) > 0) ?? solWallets[0] ?? null;
  }

  async function ensureConnectedAccount(
    wallet: WalletStandardWallet,
  ): Promise<WalletStandardAccount | null> {
    let account = wallet.accounts?.[0];
    if (!account) {
      const connectFeat = wallet.features["standard:connect"] as
        | { connect: () => Promise<{ accounts: readonly WalletStandardAccount[] }> }
        | undefined;
      if (connectFeat?.connect) {
        const res = await connectFeat.connect();
        account = res.accounts?.[0] ?? wallet.accounts?.[0];
      }
    }
    return account ?? null;
  }

  async function handleConnectOnly(preferredWalletName?: string): Promise<{
    walletAddress?: string;
    walletName?: string;
    error?: string;
  }> {
    const wallet = pickWallet(preferredWalletName);
    if (!wallet) {
      return {
        error:
          "No Solana browser wallet (Phantom, Solflare, or Backpack) detected. Make sure your wallet extension is installed and unlocked.",
      };
    }
    try {
      const account = await ensureConnectedAccount(wallet);
      if (!account?.address) {
        return { error: `Unlock and approve connection in ${wallet.name}.` };
      }
      publishWallets();
      return { walletAddress: account.address, walletName: wallet.name };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : "Wallet connection cancelled or failed.",
      };
    }
  }

  async function handleSignTx(params: {
    transactionBase64: string;
    sendDirectly: boolean;
    preferredWalletName?: string;
  }): Promise<{
    signedTransactionBase64?: string;
    signature?: string;
    walletAddress?: string;
    walletName?: string;
    error?: string;
  }> {
    const wallet = pickWallet(params.preferredWalletName);
    if (!wallet) {
      return {
        error:
          "No Solana browser wallet (Phantom, Solflare, or Backpack) detected. Make sure your wallet extension is installed and unlocked.",
      };
    }
    try {
      const account = await ensureConnectedAccount(wallet);
      if (!account?.address) {
        return { error: `Unlock and connect ${wallet.name} to sign this transaction.` };
      }
      const txBytes = base64ToBytes(params.transactionBase64);

      if (params.sendDirectly && wallet.features["solana:signAndSendTransaction"]) {
        const feat = wallet.features["solana:signAndSendTransaction"] as {
          signAndSendTransaction: (input: {
            account: WalletStandardAccount;
            chain: string;
            transaction: Uint8Array;
          }) => Promise<Array<{ signature: Uint8Array }>>;
        };
        const [out] = await feat.signAndSendTransaction({
          account,
          chain: "solana:mainnet",
          transaction: txBytes,
        });
        return {
          signature: out?.signature ? bytesToBase58(out.signature) : undefined,
          walletAddress: account.address,
          walletName: wallet.name,
        };
      }

      if (wallet.features["solana:signTransaction"]) {
        const feat = wallet.features["solana:signTransaction"] as {
          signTransaction: (input: {
            account: WalletStandardAccount;
            chain: string;
            transaction: Uint8Array;
          }) => Promise<Array<{ signedTransaction: Uint8Array }>>;
        };
        const [out] = await feat.signTransaction({
          account,
          chain: "solana:mainnet",
          transaction: txBytes,
        });
        if (!out?.signedTransaction) {
          return { error: `${wallet.name} did not return a signed transaction.` };
        }
        return {
          signedTransactionBase64: bytesToBase64(out.signedTransaction),
          walletAddress: account.address,
          walletName: wallet.name,
        };
      }

      return { error: `${wallet.name} does not support Solana transaction signing.` };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : "Wallet signing cancelled or failed.",
      };
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data as
      | {
          source?: string;
          type?: string;
          requestId?: string;
          transactionBase64?: string;
          sendDirectly?: boolean;
          walletName?: string;
        }
      | null;
    if (!data || data.source !== CONTENT_SOURCE) return;

    if (data.type === "LIST_WALLETS") {
      publishWallets();
      return;
    }

    if (data.type === "CONNECT_WALLET") {
      void handleConnectOnly(data.walletName).then((res) => {
        window.postMessage(
          { source: SOURCE, type: "CONNECT_RESULT", requestId: data.requestId, ...res },
          "*",
        );
      });
      return;
    }

    if (data.type === "SIGN_TX" && data.transactionBase64) {
      void handleSignTx({
        transactionBase64: data.transactionBase64,
        sendDirectly: Boolean(data.sendDirectly),
        preferredWalletName: data.walletName,
      }).then((res) => {
        window.postMessage(
          { source: SOURCE, type: "SIGN_RESULT", requestId: data.requestId, ...res },
          "*",
        );
      });
    }
  });

  // Broadcast once shortly after load for late-initializing wallet extensions
  setTimeout(publishWallets, 150);
  setTimeout(publishWallets, 650);
})();
