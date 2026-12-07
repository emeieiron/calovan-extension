import {
  createKeyPairFromPrivateKeyBytes,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
} from "@solana/kit";

export const STORAGE_PIP_VAULT_LOCAL_KEY = "calovan_pip_vault_v1";
export const STORAGE_PIP_VAULT_SESSION_KEY = "calovan_pip_vault_unlocked_v1";

const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const MIN_PASSPHRASE_LEN = 6;

export interface EncryptedPipVaultRecord {
  version: 1;
  publicKey: string;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAtMs: number;
}

interface UnlockedVaultSessionRecord {
  publicKey: string;
  seedB64: string;
  unlockedAtMs: number;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const encoded = new TextEncoder().encode(passphrase);
  const baseKey = await crypto.subtle.importKey("raw", encoded, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Derive the Solana Base58 address from a 32-byte Ed25519 private seed. */
export async function deriveAddressFromSeed(seed32: Uint8Array): Promise<string> {
  if (seed32.byteLength !== 32) {
    throw new Error("Ed25519 seed must be exactly 32 bytes.");
  }
  const keyPair = await createKeyPairFromPrivateKeyBytes(seed32, true);
  return String(await getAddressFromPublicKey(keyPair.publicKey));
}

/**
 * Exports a Phantom/Solflare-compatible 64-byte Base58 secret key (32-byte seed + 32-byte public key).
 */
export async function exportSolanaSecretKeyBase58(seed32: Uint8Array): Promise<string> {
  if (seed32.byteLength !== 32) {
    throw new Error("Ed25519 seed must be exactly 32 bytes.");
  }
  const keyPair = await createKeyPairFromPrivateKeyBytes(seed32, true);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const full64 = new Uint8Array(64);
  full64.set(seed32, 0);
  full64.set(rawPub, 32);
  return getBase58Decoder().decode(full64);
}

/**
 * Parses a Solana private key from either:
 * - Base58 64-byte Phantom/Solflare secret key
 * - Base58 32-byte raw Ed25519 seed
 * - JSON array of 64 or 32 byte integers (Solana CLI format)
 */
export function parseSolanaSecretKey(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Enter a Solana secret key to import.");
  }

  let bytes: Uint8Array;
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("Invalid JSON byte array secret key.");
    }
    if (
      !Array.isArray(parsed) ||
      (parsed.length !== 32 && parsed.length !== 64) ||
      !parsed.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255)
    ) {
      throw new Error("JSON secret key must be an array of 32 or 64 byte numbers.");
    }
    bytes = Uint8Array.from(parsed);
  } else {
    try {
      bytes = new Uint8Array(getBase58Encoder().encode(trimmed));
    } catch {
      throw new Error("Secret key is not valid Base58 or JSON array.");
    }
    if (bytes.byteLength !== 32 && bytes.byteLength !== 64) {
      throw new Error("Secret key must decode to 32 or 64 bytes.");
    }
  }

  return bytes.slice(0, 32);
}

export async function encryptSeedWithPassphrase(
  seed32: Uint8Array,
  passphrase: string,
): Promise<EncryptedPipVaultRecord> {
  if (passphrase.length < MIN_PASSPHRASE_LEN) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LEN} characters.`);
  }
  if (seed32.byteLength !== 32) {
    throw new Error("Ed25519 seed must be 32 bytes.");
  }
  const publicKey = await deriveAddressFromSeed(seed32);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const aesKey = await deriveAesKey(passphrase, salt);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(seed32),
    ),
  );

  return {
    version: 1,
    publicKey,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
    createdAtMs: Date.now(),
  };
}

export async function decryptSeedWithPassphrase(
  record: EncryptedPipVaultRecord,
  passphrase: string,
): Promise<Uint8Array> {
  const salt = base64ToBytes(record.saltB64);
  const iv = base64ToBytes(record.ivB64);
  const ciphertext = base64ToBytes(record.ciphertextB64);
  const aesKey = await deriveAesKey(passphrase, salt);

  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(ciphertext),
      ),
    );
    if (plain.byteLength !== 32) {
      throw new Error("Corrupted key material.");
    }
    return plain;
  } catch {
    throw new Error("Incorrect passphrase.");
  }
}

/**
 * Signs any Solana wire transaction (legacy or v0, e.g. Jupiter Prediction or Phoenix Rise SDK)
 * locally using Web Crypto Ed25519 without touching any external wallet popup.
 */
export async function signWireTransactionWithSeed(
  transactionBase64: string,
  seed32: Uint8Array,
): Promise<{ signedTransactionBase64: string; signature: string; signerAddress: string }> {
  const keyPair = await createKeyPairFromPrivateKeyBytes(seed32, true);
  const signerAddress = String(await getAddressFromPublicKey(keyPair.publicKey));
  const wireBytes = base64ToBytes(transactionBase64);
  const decodedTx = getTransactionDecoder().decode(wireBytes);
  const signedTx = await partiallySignTransaction([keyPair], decodedTx);
  const signedTransactionBase64 = String(getBase64EncodedWireTransaction(signedTx));
  const signature = String(getSignatureFromTransaction(signedTx));
  return { signedTransactionBase64, signature, signerAddress };
}

// --- Chrome Storage Vault Lifecycle Helpers (used by MV3 Service Worker) ---

export async function readEncryptedVaultRecord(): Promise<EncryptedPipVaultRecord | null> {
  const res = await chrome.storage.local.get(STORAGE_PIP_VAULT_LOCAL_KEY);
  const raw = res[STORAGE_PIP_VAULT_LOCAL_KEY] as EncryptedPipVaultRecord | undefined;
  if (!raw || raw.version !== 1 || !raw.publicKey || !raw.ciphertextB64) {
    return null;
  }
  return raw;
}

export async function readUnlockedVaultSeed(): Promise<{
  publicKey: string;
  seed32: Uint8Array;
} | null> {
  const res = await chrome.storage.session.get(STORAGE_PIP_VAULT_SESSION_KEY);
  const raw = res[STORAGE_PIP_VAULT_SESSION_KEY] as UnlockedVaultSessionRecord | undefined;
  if (!raw || !raw.publicKey || !raw.seedB64) {
    return null;
  }
  const seed32 = base64ToBytes(raw.seedB64);
  if (seed32.byteLength !== 32) return null;
  return { publicKey: raw.publicKey, seed32 };
}

async function storeUnlockedSeed(publicKey: string, seed32: Uint8Array): Promise<void> {
  const record: UnlockedVaultSessionRecord = {
    publicKey,
    seedB64: bytesToBase64(seed32),
    unlockedAtMs: Date.now(),
  };
  await chrome.storage.session.set({ [STORAGE_PIP_VAULT_SESSION_KEY]: record });
}

export async function createOrImportPipWallet(params: {
  passphrase: string;
  secretKeyRaw?: string;
}): Promise<{ publicKey: string }> {
  const seed32 = params.secretKeyRaw?.trim()
    ? parseSolanaSecretKey(params.secretKeyRaw)
    : crypto.getRandomValues(new Uint8Array(32));

  const encrypted = await encryptSeedWithPassphrase(seed32, params.passphrase);
  await chrome.storage.local.set({ [STORAGE_PIP_VAULT_LOCAL_KEY]: encrypted });
  await storeUnlockedSeed(encrypted.publicKey, seed32);
  return { publicKey: encrypted.publicKey };
}

export async function unlockPipWallet(passphrase: string): Promise<{ publicKey: string }> {
  const encrypted = await readEncryptedVaultRecord();
  if (!encrypted) {
    throw new Error("No PiP Quick Wallet configured yet.");
  }
  const seed32 = await decryptSeedWithPassphrase(encrypted, passphrase);
  await storeUnlockedSeed(encrypted.publicKey, seed32);
  return { publicKey: encrypted.publicKey };
}

export async function lockPipWallet(): Promise<void> {
  await chrome.storage.session.remove(STORAGE_PIP_VAULT_SESSION_KEY);
}

export async function wipePipWallet(): Promise<void> {
  await Promise.all([
    chrome.storage.session.remove(STORAGE_PIP_VAULT_SESSION_KEY),
    chrome.storage.local.remove(STORAGE_PIP_VAULT_LOCAL_KEY),
  ]);
}

export async function exportPipWalletSecret(passphrase: string): Promise<{
  publicKey: string;
  secretKeyBase58: string;
}> {
  const encrypted = await readEncryptedVaultRecord();
  if (!encrypted) {
    throw new Error("No PiP Quick Wallet configured yet.");
  }
  const seed32 = await decryptSeedWithPassphrase(encrypted, passphrase);
  const secretKeyBase58 = await exportSolanaSecretKeyBase58(seed32);
  return { publicKey: encrypted.publicKey, secretKeyBase58 };
}
