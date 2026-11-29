import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type EncryptedSecret = { iv: Buffer; ciphertext: Buffer; tag: Buffer };

/**
 * Decrypts a secret the web app stored (AES-256-GCM, see src/lib/vault.ts). `context` must be
 * the same text it was encrypted with (`<user id>:<provider>`), so a row copied to another
 * user or provider fails here instead of working.
 */
export function decryptSecret(
  secret: EncryptedSecret,
  context: string,
  keyHex: string,
): string {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32)
    throw new Error("ENCRYPTION_KEY must be 64 hex characters (32 bytes)");
  const decipher = createDecipheriv("aes-256-gcm", key, secret.iv);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(secret.tag);
  return Buffer.concat([
    decipher.update(secret.ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Encrypts a secret the same way the web app does (src/lib/vault.ts), so either side can store it.
 * The agent needs it for one thing: saving OAuth tokens it refreshed (see integrations/vercel-mcp.ts).
 */
export function encryptSecret(
  plain: string,
  context: string,
  keyHex: string,
): EncryptedSecret {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32)
    throw new Error("ENCRYPTION_KEY must be 64 hex characters (32 bytes)");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  return { iv, ciphertext, tag: cipher.getAuthTag() };
}
