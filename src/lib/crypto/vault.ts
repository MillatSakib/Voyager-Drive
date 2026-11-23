import crypto from "crypto";
import { getMasterKey, deriveKey } from "./kek";

export interface EncryptedVaultValue {
  iv: string; // hex
  ct: string; // hex
  tag: string; // hex
}

export function encryptVault(
  plaintext: string | Buffer,
  info: string,
  aadStr: string = ""
): EncryptedVaultValue {
  const masterKey = getMasterKey();
  const subKey = deriveKey(masterKey, info);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", subKey, iv);

  if (aadStr) {
    cipher.setAAD(Buffer.from(aadStr, "utf8"));
  }

  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, "utf8");
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    iv: iv.toString("hex"),
    ct: ct.toString("hex"),
    tag: tag.toString("hex"),
  };
}

export function decryptVault(
  enc: EncryptedVaultValue,
  info: string,
  aadStr: string = ""
): Buffer {
  const masterKey = getMasterKey();
  const subKey = deriveKey(masterKey, info);
  const iv = Buffer.from(enc.iv, "hex");
  const ct = Buffer.from(enc.ct, "hex");
  const tag = Buffer.from(enc.tag, "hex");

  const decipher = crypto.createDecipheriv("aes-256-gcm", subKey, iv);
  decipher.setAuthTag(tag);
  if (aadStr) {
    decipher.setAAD(Buffer.from(aadStr, "utf8"));
  }

  return Buffer.concat([decipher.update(ct), decipher.final()]);
}
