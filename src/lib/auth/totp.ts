import * as OTPAuth from "otpauth";
import crypto from "crypto";
import { encryptVault, decryptVault } from "../crypto/vault";
import { hashToken, timingSafeCompare } from "../crypto/kek";

export interface TotpEnrollment {
  secretBase32: string;
  uri: string;
  recoveryCodes: string[];
  recoveryCodeHashes: string[];
}

export function generateTotp(email: string, issuer: string = "VoyagerDrive"): TotpEnrollment {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer,
    label: email,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret,
  });

  const recoveryCodes: string[] = [];
  const recoveryCodeHashes: string[] = [];

  for (let i = 0; i < 10; i++) {
    const code = crypto.randomBytes(5).toString("hex").toUpperCase(); // 10 chars
    recoveryCodes.push(code);
    recoveryCodeHashes.push(hashToken(code));
  }

  return {
    secretBase32: secret.base32,
    uri: totp.toString(),
    recoveryCodes,
    recoveryCodeHashes,
  };
}

export function encryptTotpSecret(secretBase32: string, userId: string): { iv: string; ct: string; tag: string } {
  return encryptVault(secretBase32, "totp", userId);
}

export function decryptTotpSecret(
  enc: { iv: string; ct: string; tag: string },
  userId: string
): string {
  const buf = decryptVault(enc, "totp", userId);
  return buf.toString("utf8");
}

export function verifyTotpToken(
  secretBase32: string,
  token: string,
  lastUsedStep: number = 0
): { valid: boolean; step: number } {
  const totp = new OTPAuth.TOTP({
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });

  const delta = totp.validate({ token, window: 1 });
  if (delta === null) {
    return { valid: false, step: 0 };
  }

  const currentStep = Math.floor(Date.now() / 30000) + delta;
  // Anti-replay: Reject if this step has already been used
  if (currentStep <= lastUsedStep) {
    return { valid: false, step: 0 };
  }

  return { valid: true, step: currentStep };
}

export function verifyRecoveryCode(
  inputCode: string,
  storedHashes: string[]
): { valid: boolean; remainingHashes: string[] } {
  const clean = inputCode.trim().toUpperCase();
  const inputHash = hashToken(clean);

  const idx = storedHashes.findIndex((h) => timingSafeCompare(h, inputHash));
  if (idx === -1) {
    return { valid: false, remainingHashes: storedHashes };
  }

  const updated = [...storedHashes];
  updated.splice(idx, 1);
  return { valid: true, remainingHashes: updated };
}
