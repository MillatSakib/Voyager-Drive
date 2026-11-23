import { NextRequest } from "next/server";
import { z } from "zod";
import { getValidShareByToken, verifyShareOtp } from "@/lib/shares/repo";
import { extractClientIp } from "@/lib/auth/session";
import { okResponse, errorResponse } from "@/lib/http";

const otpVerifySchema = z.object({
  email: z.string().email(),
  code: z.string().length(6),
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
    const { email, code } = otpVerifySchema.parse(body);

    await verifyShareOtp(share, email, code, ip);

    return okResponse({ message: "Verification successful" });
  } catch (err) {
    return errorResponse(err);
  }
}
