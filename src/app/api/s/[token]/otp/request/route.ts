import { NextRequest } from "next/server";
import { z } from "zod";
import { getValidShareByToken, requestShareOtp } from "@/lib/shares/repo";
import { extractClientIp } from "@/lib/auth/session";
import { okResponse, errorResponse } from "@/lib/http";

const otpReqSchema = z.object({
  email: z.string().email(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const ip = extractClientIp(req);
    const { token } = await params;
    const { share } = await getValidShareByToken(token);

    const body = await req.json();
    const { email } = otpReqSchema.parse(body);

    // Send OTP if matching, respond uniformly either way
    await requestShareOtp(share, email, ip);

    return okResponse({
      message: "If this email address was invited, a 6-digit verification code has been sent.",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
