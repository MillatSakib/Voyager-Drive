import { collections, UserDoc } from "../db";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
}

export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  const rateLimitsCol = await collections.rateLimits();
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowSeconds * 1000);

  const doc = await rateLimitsCol.findOneAndUpdate(
    { key },
    {
      $inc: { count: 1 },
      $setOnInsert: { resetAt },
    },
    {
      upsert: true,
      returnDocument: "after",
    }
  );

  if (!doc) {
    return { allowed: true, remaining: maxRequests - 1, resetAt };
  }

  // If previous window has passed, reset
  if (doc.resetAt && new Date(doc.resetAt) < now) {
    await rateLimitsCol.updateOne(
      { key },
      { $set: { count: 1, resetAt } }
    );
    return { allowed: true, remaining: maxRequests - 1, resetAt };
  }

  const count = doc.count || 1;
  const allowed = count <= maxRequests;
  const remaining = Math.max(0, maxRequests - count);

  return { allowed, remaining, resetAt: doc.resetAt || resetAt };
}

export async function recordFailedLogin(user: UserDoc | null, ip: string): Promise<{ locked: boolean; lockedUntil?: Date }> {
  // IP-level rate limit
  const maxIpAttempts = process.env.NODE_ENV === "development" ? 100 : 10;
  await checkRateLimit(`login_ip:${ip}`, maxIpAttempts, 600);

  if (!user) {
    return { locked: false };
  }

  const usersCol = await collections.users();
  const newFailCount = (user.failedLogins || 0) + 1;

  const maxFails = process.env.NODE_ENV === "development" ? 20 : 5;
  if (newFailCount >= maxFails) {
    // Lock for 15 minutes exponential (15m * 2^(newFailCount - maxFails))
    const lockMinutes = 15 * Math.pow(2, Math.min(newFailCount - maxFails, 4));
    const lockedUntil = new Date(Date.now() + lockMinutes * 60 * 1000);

    await usersCol.updateOne(
      { _id: user._id },
      {
        $set: { failedLogins: newFailCount, lockedUntil },
      }
    );
    return { locked: true, lockedUntil };
  }

  await usersCol.updateOne(
    { _id: user._id },
    { $inc: { failedLogins: 1 } }
  );

  return { locked: false };
}

export async function resetFailedLogins(userId: any): Promise<void> {
  const usersCol = await collections.users();
  await usersCol.updateOne(
    { _id: userId },
    { $set: { failedLogins: 0, lockedUntil: null } }
  );
}

export function isAccountLocked(user: UserDoc): boolean {
  if (!user.lockedUntil) return false;
  return new Date() < new Date(user.lockedUntil);
}
