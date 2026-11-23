import { NextRequest } from "next/server";
import { z } from "zod";
import { getValidShareByToken, createShareSession } from "@/lib/shares/repo";
import { verifyPassword } from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { extractClientIp } from "@/lib/auth/session";
import { okResponse, errorResponse, UnauthorizedError, TooManyRequestsError } from "@/lib/http";

const passwordSchema = z.object({
  password: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const ip = extractClientIp(req);
    const { token } = await params;
    const { share } = await getValidShareByToken(token);

    if (!share.passwordHash) {
      return okResponse({ message: "No password required" });
    }

    const rateKey = `share_pw:${share._id.toString()}:${ip}`;
    const rate = await checkRateLimit(rateKey, 10, 600);
    if (!rate.allowed) {
      throw new TooManyRequestsError("Too many password attempts. Please wait.");
    }

    const body = await req.json();
    const { password } = passwordSchema.parse(body);

    const isMatch = await verifyPassword(share.passwordHash, password);
    if (!isMatch) {
      throw new UnauthorizedError("Incorrect share password");
    }

    await createShareSession(share._id);

    return okResponse({ message: "Password verified successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
