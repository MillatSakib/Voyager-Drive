import crypto from "crypto";
import { deriveKey } from "./kek";

const MAGIC_HEADER = Buffer.from("CDV1"); // 4 bytes

export function buildChunkAad(
  fileId: string,
  index: number,
  plainSize: number,
  totalChunks: number
): Buffer {
  const fileIdBuf = Buffer.from(fileId, "utf8");
  const metaBuf = Buffer.alloc(12);
  metaBuf.writeUInt32BE(index, 0);
  metaBuf.writeUInt32BE(plainSize, 4);
  metaBuf.writeUInt32BE(totalChunks, 8);
  return Buffer.concat([fileIdBuf, metaBuf]);
}

export function deriveChunkKey(dek: Buffer, fileId: string, index: number): Buffer {
  const infoBuf = Buffer.alloc(12);
  infoBuf.write("chunk-v1", 0, 8, "utf8");
  infoBuf.writeUInt32BE(index, 8);
  return deriveKey(dek, infoBuf.toString("latin1"), fileId, 32);
}

export interface EncryptedChunkResult {
  storedBuffer: Buffer;
  nonce: string; // hex
  sha256Hex: string;
}

export function encryptChunk(
  dek: Buffer,
  fileId: string,
  index: number,
  totalChunks: number,
  plainBuffer: Buffer
): EncryptedChunkResult {
  const plainSize = plainBuffer.length;
  const chunkKey = deriveChunkKey(dek, fileId, index);
  const nonce = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv("aes-256-gcm", chunkKey, nonce);
  const aad = buildChunkAad(fileId, index, plainSize, totalChunks);
  cipher.setAAD(aad);

  const ct = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const tag = cipher.getAuthTag(); // 16 bytes

  // Layout: "CDV1"(4) || nonce(12) || ciphertext || tag(16)
  const storedBuffer = Buffer.concat([MAGIC_HEADER, nonce, ct, tag]);
  const sha256Hex = crypto.createHash("sha256").update(storedBuffer).digest("hex");

  return {
    storedBuffer,
    nonce: nonce.toString("hex"),
    sha256Hex,
  };
}

export function decryptChunk(
  dek: Buffer,
  fileId: string,
  index: number,
  totalChunks: number,
  storedBuffer: Buffer
): Buffer {
  if (storedBuffer.length < 32) {
    throw new Error("Invalid stored chunk: buffer too small");
  }

  // Verify magic header
  const magic = storedBuffer.subarray(0, 4);
  if (!magic.equals(MAGIC_HEADER)) {
    throw new Error("Invalid chunk magic header");
  }

  const nonce = storedBuffer.subarray(4, 16);
  const tag = storedBuffer.subarray(storedBuffer.length - 16);
  const ct = storedBuffer.subarray(16, storedBuffer.length - 16);

  const plainSize = ct.length;
  const chunkKey = deriveChunkKey(dek, fileId, index);
  const aad = buildChunkAad(fileId, index, plainSize, totalChunks);

  const decipher = crypto.createDecipheriv("aes-256-gcm", chunkKey, nonce);
  decipher.setAuthTag(tag);
  decipher.setAAD(aad);

  return Buffer.concat([decipher.update(ct), decipher.final()]);
}
