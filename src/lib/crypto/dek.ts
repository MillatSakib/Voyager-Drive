import crypto from "crypto";
import { getMasterKey } from "./kek";
import { env } from "../env";

export interface WrappedDek {
  iv: string; // hex
  ct: string; // hex
  tag: string; // hex
  kekVersion: number;
}

export function generateDek(): Buffer {
  return crypto.randomBytes(32);
}

export function wrapDek(
  dek: Buffer,
  fileId: string,
  kekVersion: number = env.ACTIVE_KEK_VERSION
): WrappedDek {
  const masterKey = getMasterKey(kekVersion);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(fileId, "utf8"));

  const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    iv: iv.toString("hex"),
    ct: ct.toString("hex"),
    tag: tag.toString("hex"),
    kekVersion,
  };
}

export function unwrapDek(wrapped: WrappedDek, fileId: string): Buffer {
  const masterKey = getMasterKey(wrapped.kekVersion);
  const iv = Buffer.from(wrapped.iv, "hex");
  const ct = Buffer.from(wrapped.ct, "hex");
  const tag = Buffer.from(wrapped.tag, "hex");

  const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAuthTag(tag);
  decipher.setAAD(Buffer.from(fileId, "utf8"));

  return Buffer.concat([decipher.update(ct), decipher.final()]);
}
