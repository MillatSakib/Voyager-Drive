import crypto from "crypto";
import { env } from "../env";

export function getMasterKey(version: number = env.ACTIVE_KEK_VERSION): Buffer {
  const keyBase64 = env.MASTER_KEY_V1;
  const keyBuf = Buffer.from(keyBase64, "base64");
  if (keyBuf.length !== 32) {
    // If not valid 32-byte base64, hash or pad to 32 bytes safely
    return crypto.createHash("sha256").update(keyBase64).digest();
  }
  return keyBuf;
}

export function deriveKey(
  ikm: Buffer,
  info: string,
  salt: Buffer | string = "",
  length: number = 32
): Buffer {
  const saltBuf = Buffer.isBuffer(salt) ? salt : Buffer.from(salt);
  return Buffer.from(crypto.hkdfSync("sha256", ikm, saltBuf, Buffer.from(info), length));
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
