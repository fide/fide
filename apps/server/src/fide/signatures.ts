// @effect-diagnostics nodeBuiltinImport:off -- Ed25519 signing is a Node runtime boundary.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";

// Keys travel as base64 DER: PKCS#8 for private keys and SPKI for public keys.
const privateKey = (encoded: string) =>
  createPrivateKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "pkcs8" });
const publicKey = (encoded: string) =>
  createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });

function requireEd25519(key: { asymmetricKeyType?: string }) {
  if (key.asymmetricKeyType !== "ed25519") throw new Error("An Ed25519 key is required.");
}

export function generateSigningKey() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

export function signMessage(encodedPrivateKey: string, message: string) {
  const key = privateKey(encodedPrivateKey);
  requireEd25519(key);
  return sign(null, Buffer.from(message), key).toString("base64");
}

export function verifyMessage(encodedPublicKey: string, message: string, signature: string) {
  try {
    const key = publicKey(encodedPublicKey);
    requireEd25519(key);
    return verify(null, Buffer.from(message), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
