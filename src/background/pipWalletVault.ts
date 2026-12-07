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
import { base64ToBytes, bytesToBase64, toArrayBuffer } from "../shared/encoding";
import type {
  PasskeyEnrollPayload,
  PasskeyUnlockPayload,
} from "../shared/extensionMessages";
import type { PipWalletUnlockMethod } from "../shared/roomTypes";

export { base64ToBytes, bytesToBase64 };

export const STORAGE_PIP_VAULT_LOCAL_KEY = "calovan_pip_vault_v1";
export const STORAGE_PIP_VAULT_SESSION_KEY = "calovan_pip_vault_unlocked_v1";

const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const MIN_PASSPHRASE_LEN = 6;
const HKDF_INFO = new TextEncoder().encode("calovan-pip-wallet-v2-aes-gcm");
/** Auto-lock unlocked 1-Click session seed after 60 minutes. */
export const UNLOCKED_VAULT_TTL_MS = 60 * 60 * 1000;

export interface EncryptedPipVaultV1Record {
  version: 1;
  publicKey: string;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAtMs: number;
}

export interface EncryptedPipVaultV2PrfRecord {
  version: 2;
  unlockMethod: "passkey_prf";
  publicKey: string;
  credentialIdB64: string;
  rpId: string | null;
  prfSaltB64: string;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAtMs: number;
}

export interface EncryptedPipVaultV2AssertionRecord {
  version: 2;
  unlockMethod: "passkey_assertion";
  publicKey: string;
  credentialIdB64: string;
  rpId: string | null;
  publicKeySpkiB64: string;
  publicKeyAlg: number;
  deviceWrapKeyB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAtMs: number;
}

export type EncryptedPipVaultRecord =
  | EncryptedPipVaultV1Record
  | EncryptedPipVaultV2PrfRecord
  | EncryptedPipVaultV2AssertionRecord;

interface UnlockedVaultSessionRecord {
  publicKey: string;
  seedB64: string;
  unlockedAtMs: number;
}

export function getVaultUnlockMethod(record: EncryptedPipVaultRecord | null): PipWalletUnlockMethod | null {
  if (!record) return null;
  if (record.version === 1) return "passphrase";
  return record.unlockMethod;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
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

async function deriveAesKeyFromPrfSecret(
  prfSecret: Uint8Array,
  salt: Uint8Array,
): Promise<CryptoKey> {
  if (prfSecret.byteLength < 16) {
    throw new Error("Passkey PRF secret is invalid.");
  }
  const ikm = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(prfSecret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(HKDF_INFO),
    },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function importRawAesKey(raw32: Uint8Array): Promise<CryptoKey> {
  if (raw32.byteLength !== 32) {
    throw new Error("Vault wrapping key must be 32 bytes.");
  }
  return crypto.subtle.importKey("raw", toArrayBuffer(raw32), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Converts a WebAuthn ASN.1 DER-encoded ECDSA P-256 signature (`SEQUENCE { INTEGER r, INTEGER s }`)
 * into the raw 64-byte IEEE P1363 `(r || s)` format required by Web Crypto `ECDSA`.
 */
export function derSignatureToP1363(der: Uint8Array, coordBytes = 32): Uint8Array {
  let offset = 0;
  if (der.byteLength < 8 || der[offset++] !== 0x30) {
    throw new Error("Invalid DER ECDSA signature header.");
  }
  let seqLen = der[offset++];
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.byteLength) {
      throw new Error("Invalid DER sequence length.");
    }
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | der[offset++];
    }
  }
  if (offset + seqLen > der.byteLength) {
    throw new Error("Truncated DER ECDSA signature.");
  }

  const readInt = (): Uint8Array => {
    if (offset >= der.byteLength || der[offset++] !== 0x02) {
      throw new Error("Expected DER INTEGER in ECDSA signature.");
    }
    if (offset >= der.byteLength) {
      throw new Error("Missing DER INTEGER length.");
    }
    const len = der[offset++];
    if (len === 0 || offset + len > der.byteLength) {
      throw new Error("Invalid DER INTEGER length.");
    }
    let slice = der.subarray(offset, offset + len);
    offset += len;
    while (slice.byteLength > 0 && slice[0] === 0x00) {
      slice = slice.subarray(1);
    }
    if (slice.byteLength > coordBytes) {
      throw new Error("DER INTEGER exceeds P-256 coordinate size.");
    }
    const padded = new Uint8Array(coordBytes);
    padded.set(slice, coordBytes - slice.byteLength);
    return padded;
  };

  const r = readInt();
  const s = readInt();
  const out = new Uint8Array(coordBytes * 2);
  out.set(r, 0);
  out.set(s, coordBytes);
  return out;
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
): Promise<EncryptedPipVaultV1Record> {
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
  record: EncryptedPipVaultV1Record,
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

export async function encryptSeedWithPasskeyPrf(
  seed32: Uint8Array,
  params: {
    credentialIdB64: string;
    rpId: string | null;
    prfSaltB64: string;
    prfSecret: Uint8Array;
  },
): Promise<EncryptedPipVaultV2PrfRecord> {
  if (seed32.byteLength !== 32) {
    throw new Error("Ed25519 seed must be 32 bytes.");
  }
  if (!params.credentialIdB64 || !params.prfSaltB64) {
    throw new Error("Passkey credential metadata is incomplete.");
  }
  const publicKey = await deriveAddressFromSeed(seed32);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const aesKey = await deriveAesKeyFromPrfSecret(params.prfSecret, salt);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(seed32),
    ),
  );

  return {
    version: 2,
    unlockMethod: "passkey_prf",
    publicKey,
    credentialIdB64: params.credentialIdB64,
    rpId: params.rpId,
    prfSaltB64: params.prfSaltB64,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
    createdAtMs: Date.now(),
  };
}

export async function decryptSeedWithPasskeyPrf(
  record: EncryptedPipVaultV2PrfRecord,
  prfSecret: Uint8Array,
): Promise<Uint8Array> {
  const salt = base64ToBytes(record.saltB64);
  const iv = base64ToBytes(record.ivB64);
  const ciphertext = base64ToBytes(record.ciphertextB64);
  const aesKey = await deriveAesKeyFromPrfSecret(prfSecret, salt);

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
    throw new Error("Passkey verification did not match this 1-Click key.");
  }
}

export async function encryptSeedWithPasskeyAssertion(
  seed32: Uint8Array,
  params: {
    credentialIdB64: string;
    rpId: string | null;
    publicKeySpkiB64: string;
    publicKeyAlg: number;
  },
): Promise<EncryptedPipVaultV2AssertionRecord> {
  if (seed32.byteLength !== 32) {
    throw new Error("Ed25519 seed must be 32 bytes.");
  }
  if (!params.credentialIdB64 || !params.publicKeySpkiB64) {
    throw new Error("Passkey public key metadata is incomplete.");
  }
  if (params.publicKeyAlg !== -7 && params.publicKeyAlg !== -257) {
    throw new Error("Unsupported Passkey algorithm (expected ES256 or RS256).");
  }
  const publicKey = await deriveAddressFromSeed(seed32);
  const deviceWrapKey = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const aesKey = await importRawAesKey(deviceWrapKey);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(seed32),
    ),
  );

  return {
    version: 2,
    unlockMethod: "passkey_assertion",
    publicKey,
    credentialIdB64: params.credentialIdB64,
    rpId: params.rpId,
    publicKeySpkiB64: params.publicKeySpkiB64,
    publicKeyAlg: params.publicKeyAlg,
    deviceWrapKeyB64: bytesToBase64(deviceWrapKey),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
    createdAtMs: Date.now(),
  };
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function verifyPasskeyAssertion(params: {
  record: EncryptedPipVaultV2AssertionRecord;
  expectedChallenge: Uint8Array;
  expectedOrigin?: string;
  credentialIdB64: string;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  signature: Uint8Array;
}): Promise<boolean> {
  if (params.credentialIdB64 !== params.record.credentialIdB64) {
    return false;
  }
  if (params.authenticatorData.byteLength < 37) {
    return false;
  }
  // Require both User Presence (UP, bit 0) and User Verification (UV, bit 2)
  if ((params.authenticatorData[32] & 0x05) !== 0x05) {
    return false;
  }
  if (params.record.rpId) {
    const expectedRpIdHash = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        toArrayBuffer(new TextEncoder().encode(params.record.rpId)),
      ),
    );
    if (!constantTimeEqual(params.authenticatorData.subarray(0, 32), expectedRpIdHash)) {
      return false;
    }
  }

  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    clientData = JSON.parse(new TextDecoder().decode(params.clientDataJSON)) as {
      type?: string;
      challenge?: string;
      origin?: string;
    };
  } catch {
    return false;
  }
  if (clientData.type !== "webauthn.get") {
    return false;
  }
  if (clientData.challenge !== bytesToBase64Url(params.expectedChallenge)) {
    return false;
  }
  if (params.expectedOrigin && clientData.origin !== params.expectedOrigin) {
    return false;
  }

  const clientDataHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", toArrayBuffer(params.clientDataJSON)),
  );
  const signedData = new Uint8Array(params.authenticatorData.byteLength + clientDataHash.byteLength);
  signedData.set(params.authenticatorData, 0);
  signedData.set(clientDataHash, params.authenticatorData.byteLength);

  const spki = base64ToBytes(params.record.publicKeySpkiB64);
  if (params.record.publicKeyAlg === -7) {
    const key = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(spki),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const rawSig = derSignatureToP1363(params.signature, 32);
    return crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      toArrayBuffer(rawSig),
      toArrayBuffer(signedData),
    );
  }
  if (params.record.publicKeyAlg === -257) {
    const key = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(spki),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      toArrayBuffer(params.signature),
      toArrayBuffer(signedData),
    );
  }
  return false;
}

export async function decryptSeedWithPasskeyAssertion(
  record: EncryptedPipVaultV2AssertionRecord,
  params: {
    expectedChallenge: Uint8Array;
    expectedOrigin?: string;
    credentialIdB64: string;
    authenticatorData: Uint8Array;
    clientDataJSON: Uint8Array;
    signature: Uint8Array;
  },
): Promise<Uint8Array> {
  const verified = await verifyPasskeyAssertion({ record, ...params });
  if (!verified) {
    throw new Error("Passkey verification failed.");
  }
  const aesKey = await importRawAesKey(base64ToBytes(record.deviceWrapKeyB64));
  const iv = base64ToBytes(record.ivB64);
  const ciphertext = base64ToBytes(record.ciphertextB64);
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
  if (!raw || !raw.publicKey || !raw.ciphertextB64) {
    return null;
  }
  if (raw.version === 1) return raw;
  if (raw.version === 2 && (raw.unlockMethod === "passkey_prf" || raw.unlockMethod === "passkey_assertion")) {
    return raw;
  }
  return null;
}

export async function readUnlockedVaultSeed(nowMs = Date.now()): Promise<{
  publicKey: string;
  seed32: Uint8Array;
} | null> {
  const res = await chrome.storage.session.get(STORAGE_PIP_VAULT_SESSION_KEY);
  const raw = res[STORAGE_PIP_VAULT_SESSION_KEY] as UnlockedVaultSessionRecord | undefined;
  if (!raw || !raw.publicKey || !raw.seedB64) {
    return null;
  }
  if (!Number.isFinite(raw.unlockedAtMs) || nowMs - raw.unlockedAtMs > UNLOCKED_VAULT_TTL_MS) {
    await chrome.storage.session.remove(STORAGE_PIP_VAULT_SESSION_KEY).catch(() => {});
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

export async function createOrImportPipWalletWithPasskey(params: {
  passkey: PasskeyEnrollPayload;
  secretKeyRaw?: string;
}): Promise<{ publicKey: string }> {
  const seed32 = params.secretKeyRaw?.trim()
    ? parseSolanaSecretKey(params.secretKeyRaw)
    : crypto.getRandomValues(new Uint8Array(32));

  let encrypted: EncryptedPipVaultV2PrfRecord | EncryptedPipVaultV2AssertionRecord;
  if (params.passkey.mode === "passkey_prf") {
    if (!params.passkey.prfSaltB64 || !params.passkey.prfSecretB64) {
      throw new Error("Passkey PRF secret was not returned.");
    }
    encrypted = await encryptSeedWithPasskeyPrf(seed32, {
      credentialIdB64: params.passkey.credentialIdB64,
      rpId: params.passkey.rpId,
      prfSaltB64: params.passkey.prfSaltB64,
      prfSecret: base64ToBytes(params.passkey.prfSecretB64),
    });
  } else {
    if (!params.passkey.publicKeySpkiB64 || typeof params.passkey.publicKeyAlg !== "number") {
      throw new Error("Passkey public key was not returned.");
    }
    encrypted = await encryptSeedWithPasskeyAssertion(seed32, {
      credentialIdB64: params.passkey.credentialIdB64,
      rpId: params.passkey.rpId,
      publicKeySpkiB64: params.passkey.publicKeySpkiB64,
      publicKeyAlg: params.passkey.publicKeyAlg,
    });
  }

  await chrome.storage.local.set({ [STORAGE_PIP_VAULT_LOCAL_KEY]: encrypted });
  await storeUnlockedSeed(encrypted.publicKey, seed32);
  return { publicKey: encrypted.publicKey };
}

async function decryptVaultWithPasskeyProof(
  encrypted: EncryptedPipVaultRecord,
  proof: PasskeyUnlockPayload,
  expectedChallenge: Uint8Array,
  expectedOrigin?: string,
): Promise<Uint8Array> {
  if (encrypted.version === 1) {
    throw new Error("This legacy session key uses a passphrase. Unlock it with your passphrase or wipe it to set up a Passkey.");
  }
  if (encrypted.unlockMethod === "passkey_prf") {
    if (!proof.prfSecretB64) {
      throw new Error("Your authenticator did not return Passkey PRF output for this credential.");
    }
    if (proof.credentialIdB64 !== encrypted.credentialIdB64) {
      throw new Error("Selected passkey does not match this 1-Click key.");
    }
    return decryptSeedWithPasskeyPrf(encrypted, base64ToBytes(proof.prfSecretB64));
  }
  return decryptSeedWithPasskeyAssertion(encrypted, {
    expectedChallenge,
    expectedOrigin,
    credentialIdB64: proof.credentialIdB64,
    authenticatorData: base64ToBytes(proof.authenticatorDataB64),
    clientDataJSON: base64ToBytes(proof.clientDataJSONB64),
    signature: base64ToBytes(proof.signatureB64),
  });
}

export async function unlockPipWallet(passphrase: string): Promise<{ publicKey: string }> {
  const encrypted = await readEncryptedVaultRecord();
  if (!encrypted) {
    throw new Error("No 1-Click Session Key configured yet.");
  }
  if (encrypted.version !== 1) {
    throw new Error("This 1-Click key is protected by a Passkey. Click Unlock with Passkey instead.");
  }
  const seed32 = await decryptSeedWithPassphrase(encrypted, passphrase);
  await storeUnlockedSeed(encrypted.publicKey, seed32);
  return { publicKey: encrypted.publicKey };
}

export async function unlockPipWalletWithPasskey(
  proof: PasskeyUnlockPayload,
  expectedChallenge: Uint8Array,
  expectedOrigin?: string,
): Promise<{ publicKey: string }> {
  const encrypted = await readEncryptedVaultRecord();
  if (!encrypted) {
    throw new Error("No 1-Click Session Key configured yet.");
  }
  const seed32 = await decryptVaultWithPasskeyProof(
    encrypted,
    proof,
    expectedChallenge,
    expectedOrigin,
  );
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
    throw new Error("No 1-Click Session Key configured yet.");
  }
  if (encrypted.version !== 1) {
    throw new Error("Verify with your Passkey to export this 1-Click key.");
  }
  const seed32 = await decryptSeedWithPassphrase(encrypted, passphrase);
  const secretKeyBase58 = await exportSolanaSecretKeyBase58(seed32);
  return { publicKey: encrypted.publicKey, secretKeyBase58 };
}

export async function exportPipWalletSecretWithPasskey(
  proof: PasskeyUnlockPayload,
  expectedChallenge: Uint8Array,
  expectedOrigin?: string,
): Promise<{
  publicKey: string;
  secretKeyBase58: string;
}> {
  const encrypted = await readEncryptedVaultRecord();
  if (!encrypted) {
    throw new Error("No 1-Click Session Key configured yet.");
  }
  const seed32 = await decryptVaultWithPasskeyProof(
    encrypted,
    proof,
    expectedChallenge,
    expectedOrigin,
  );
  const secretKeyBase58 = await exportSolanaSecretKeyBase58(seed32);
  return { publicKey: encrypted.publicKey, secretKeyBase58 };
}
