/** Encrypt short-lived completion results for authorized idempotent replay.
 * The transaction ID is authenticated as associated data so ciphertext cannot
 * be moved between reservations. The durable ledger never contains text.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

export const replayLifetimeMs = 300_000;

function key() {
  const secret = process.env.EXTENSION_IDEMPOTENCY_SECRET;
  if (!secret || secret.length < 32) throw new Error("idempotency_secret_unavailable");
  return createHmac("sha256", secret).update("extension-replay-encryption-v1").digest();
}

/** Seal a result before committing it with the terminal outcome. */
export function sealReplay(transactionId: string, text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(transactionId));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

/** Return no result for corrupt or cross-transaction ciphertext. */
export function openReplay(transactionId: string, ciphertext: string) {
  try {
    const data = Buffer.from(ciphertext, "base64url");
    if (data.length < 28) return null;
    const cipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
    cipher.setAAD(Buffer.from(transactionId));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
