import argon2 from "argon2";

export const MIN_PASSWORD_LENGTH = 8;

const COMMON_PASSWORDS = new Set([
  "password",
  "12345678",
  "qwerty12",
  "letmein1",
  "voyagerdrive",
  "voyager123",
  "password123456",
  "123456789012",
  "administrator12",
  "customdrive123",
  "welcome123456",
  "letmein123456",
  "qwertyuiop12",
]);

// Precomputed dummy hash to equalize timing on unknown user login
let dummyHash: string = "";
(async () => {
  try {
    dummyHash = await argon2.hash("dummy_auth_timing_equalization_secret", {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });
  } catch {}
})();

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(): Promise<boolean> {
  if (!dummyHash) {
    return false;
  }
  try {
    return await argon2.verify(dummyHash, "wrong_attempt_password");
  } catch {
    return false;
  }
}

export function validatePasswordPolicy(password: string, email?: string): { valid: boolean; error?: string } {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long` };
  }
  if (email && password.toLowerCase() === email.toLowerCase()) {
    return { valid: false, error: "Password cannot be identical to your email address" };
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return { valid: false, error: "Password is too common; choose a more secure password" };
  }
  return { valid: true };
}
