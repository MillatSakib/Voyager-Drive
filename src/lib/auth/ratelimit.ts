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
  const nextResetAt = new Date(now.getTime() + windowSeconds * 1000);

  // Atomically reset expired windows or increment active windows in a single pipeline update
  const doc = await rateLimitsCol.findOneAndUpdate(
    { key },
    [
      {
        $set: {
          key,
          count: {
            $cond: [
              { $or: [{ $eq: [{ $type: "$resetAt" }, "missing"] }, { $lte: ["$resetAt", now] }] },
              1,
              { $add: [{ $ifNull: ["$count", 0] }, 1] },
            ],
          },
          resetAt: {
            $cond: [
              { $or: [{ $eq: [{ $type: "$resetAt" }, "missing"] }, { $lte: ["$resetAt", now] }] },
              nextResetAt,
              "$resetAt",
            ],
          },
        },
      },
    ],
    {
      upsert: true,
      returnDocument: "after",
    }
  );

  if (!doc) {
    return { allowed: true, remaining: maxRequests - 1, resetAt: nextResetAt };
  }

  const count = doc.count || 1;
  const allowed = count <= maxRequests;
  const remaining = Math.max(0, maxRequests - count);

  return { allowed, remaining, resetAt: doc.resetAt || nextResetAt };
}

export async function recordFailedLogin(user: UserDoc | null, _ip: string): Promise<{ locked: boolean; lockedUntil?: Date }> {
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
