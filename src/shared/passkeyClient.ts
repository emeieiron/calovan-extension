import type {
  PasskeyEnrollPayload,
  PasskeyPrepareChallenge,
  PasskeyUnlockPayload,
} from "./extensionMessages";

const FALLBACK_RP_ID = "live.mcxross.xyz";

interface PrfExtensionOutput {
  prf?: {
    enabled?: boolean;
    results?: {
      first?: ArrayBuffer;
      second?: ArrayBuffer;
    };
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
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

export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

export function formatPasskeyError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") {
      return "Passkey prompt was cancelled or timed out.";
    }
    if (err.name === "SecurityError") {
      return "Passkeys require a trusted extension window. Please retry.";
    }
    if (err.name === "NotSupportedError") {
      return "This device does not support WebAuthn passkeys.";
    }
  }
  return err instanceof Error ? err.message : "Passkey verification failed.";
}

async function createCredentialWithPrf(params: {
  rpId: string | null;
  challenge: Uint8Array;
  userId: Uint8Array;
  userName: string;
  prfSalt: Uint8Array;
}): Promise<PublicKeyCredential> {
  const rp: PublicKeyCredentialRpEntity = params.rpId
    ? { name: "Calovan", id: params.rpId }
    : { name: "Calovan" };

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: toArrayBuffer(params.challenge),
      rp,
      user: {
        id: toArrayBuffer(params.userId),
        name: params.userName,
        displayName: "Calovan 1-Click Trading",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256 (Touch ID / Face ID / YubiKey / Google Password Manager)
        { type: "public-key", alg: -257 }, // RS256 (Windows Hello fallback)
      ],
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
      timeout: 60_000,
      attestation: "none",
      extensions: {
        prf: {
          eval: {
            first: toArrayBuffer(params.prfSalt),
          },
        },
      } as unknown as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  if (!cred) {
    throw new Error("Passkey creation did not return a credential.");
  }
  return cred;
}

async function evaluatePrfOnExistingCredential(params: {
  credentialId: Uint8Array;
  rpId: string | null;
  prfSalt: Uint8Array;
}): Promise<Uint8Array | null> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: toArrayBuffer(challenge),
      ...(params.rpId ? { rpId: params.rpId } : {}),
      allowCredentials: [{ id: toArrayBuffer(params.credentialId), type: "public-key" }],
      userVerification: "required",
      timeout: 60_000,
      extensions: {
        prf: {
          eval: {
            first: toArrayBuffer(params.prfSalt),
          },
        },
      } as unknown as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) return null;
  const ext = assertion.getClientExtensionResults() as unknown as PrfExtensionOutput;
  const first = ext?.prf?.results?.first;
  return first && first.byteLength >= 16 ? new Uint8Array(first) : null;
}

/**
 * Creates a new WebAuthn Passkey to protect the local 1-Click Session Key vault.
 *
 * - Primary path (`passkey_prf`): derives a hardware-backed 32-byte secret via the WebAuthn PRF
 *   extension (`eval.first` on `create`, with automatic single-step fallback to `get` if the
 *   authenticator signals `prf.enabled` without evaluating on create).
 * - Fallback path (`passkey_assertion`): on older authenticators without PRF support, stores the
 *   Passkey's SPKI public key so unlocks require a verified cryptographic Passkey assertion.
 */
export async function createVaultPasskey(opts?: {
  walletLabel?: string;
}): Promise<PasskeyEnrollPayload> {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys are not supported in this browser.");
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const prfSalt = crypto.getRandomValues(new Uint8Array(32));
  const userName = opts?.walletLabel?.trim()
    ? `1-Click Key (${opts.walletLabel.trim()})`
    : "1-Click Session Key";

  // Default to the extension's own origin (omitting rp.id). If Chrome/OS requires a DNS RP ID,
  // retry cleanly once with our manifest-authorized Calovan host (`live.mcxross.xyz`).
  let usedRpId: string | null = null;
  let cred: PublicKeyCredential;
  try {
    cred = await createCredentialWithPrf({
      rpId: null,
      challenge,
      userId,
      userName,
      prfSalt,
    });
  } catch (err) {
    if (
      err instanceof DOMException &&
      err.name === "SecurityError" &&
      window.location.protocol === "chrome-extension:"
    ) {
      usedRpId = FALLBACK_RP_ID;
      cred = await createCredentialWithPrf({
        rpId: usedRpId,
        challenge,
        userId,
        userName,
        prfSalt,
      });
    } else {
      throw new Error(formatPasskeyError(err));
    }
  }

  const credentialId = new Uint8Array(cred.rawId);
  const credentialIdB64 = bytesToBase64(credentialId);
  const ext = cred.getClientExtensionResults() as unknown as PrfExtensionOutput;

  // Case 1: Authenticator evaluated PRF directly on create() (1 tap!)
  const createFirst = ext?.prf?.results?.first;
  if (createFirst && createFirst.byteLength >= 16) {
    return {
      mode: "passkey_prf",
      credentialIdB64,
      rpId: usedRpId,
      prfSaltB64: bytesToBase64(prfSalt),
      prfSecretB64: bytesToBase64(new Uint8Array(createFirst)),
    };
  }

  // Case 2: Authenticator supports PRF (`prf.enabled: true`) but needs one `get()` to evaluate
  if (ext?.prf?.enabled) {
    try {
      const evalSecret = await evaluatePrfOnExistingCredential({
        credentialId,
        rpId: usedRpId,
        prfSalt,
      });
      if (evalSecret) {
        return {
          mode: "passkey_prf",
          credentialIdB64,
          rpId: usedRpId,
          prfSaltB64: bytesToBase64(prfSalt),
          prfSecretB64: bytesToBase64(evalSecret),
        };
      }
    } catch (err) {
      throw new Error(formatPasskeyError(err));
    }
  }

  // Case 3: Older non-PRF authenticator -> cryptographically verified Passkey assertion vault
  const att = cred.response as AuthenticatorAttestationResponse;
  const spkiBuf = typeof att.getPublicKey === "function" ? att.getPublicKey() : null;
  const alg =
    typeof att.getPublicKeyAlgorithm === "function" ? att.getPublicKeyAlgorithm() : -7;

  if (!spkiBuf || (alg !== -7 && alg !== -257)) {
    throw new Error(
      "This authenticator does not expose a compatible Passkey public key or PRF extension.",
    );
  }

  return {
    mode: "passkey_assertion",
    credentialIdB64,
    rpId: usedRpId,
    publicKeySpkiB64: bytesToBase64(new Uint8Array(spkiBuf)),
    publicKeyAlg: alg,
  };
}

/**
 * Prompts the user's Passkey (Touch ID / Face ID / Windows Hello / security key) to verify
 * presence and derive the PRF secret (when applicable) for unlocking or exporting the vault.
 */
export async function verifyVaultPasskey(
  prep: PasskeyPrepareChallenge,
): Promise<PasskeyUnlockPayload> {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys are not supported in this browser.");
  }

  const challenge = base64ToBytes(prep.challengeB64);
  const credentialId = base64ToBytes(prep.credentialIdB64);
  const prfSalt = prep.prfSaltB64 ? base64ToBytes(prep.prfSaltB64) : null;

  let assertion: PublicKeyCredential | null;
  try {
    assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: toArrayBuffer(challenge),
        ...(prep.rpId ? { rpId: prep.rpId } : {}),
        allowCredentials: [{ id: toArrayBuffer(credentialId), type: "public-key" }],
        userVerification: "required",
        timeout: 60_000,
        ...(prfSalt
          ? {
              extensions: {
                prf: {
                  eval: {
                    first: toArrayBuffer(prfSalt),
                  },
                },
              } as unknown as AuthenticationExtensionsClientInputs,
            }
          : {}),
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw new Error(formatPasskeyError(err));
  }

  if (!assertion) {
    throw new Error("Passkey prompt did not return an assertion.");
  }

  const resp = assertion.response as AuthenticatorAssertionResponse;
  const ext = assertion.getClientExtensionResults() as unknown as PrfExtensionOutput;
  const prfFirst = ext?.prf?.results?.first;

  return {
    challengeB64: prep.challengeB64,
    credentialIdB64: bytesToBase64(new Uint8Array(assertion.rawId)),
    authenticatorDataB64: bytesToBase64(new Uint8Array(resp.authenticatorData)),
    clientDataJSONB64: bytesToBase64(new Uint8Array(resp.clientDataJSON)),
    signatureB64: bytesToBase64(new Uint8Array(resp.signature)),
    ...(prfFirst && prfFirst.byteLength >= 16
      ? { prfSecretB64: bytesToBase64(new Uint8Array(prfFirst)) }
      : {}),
  };
}
