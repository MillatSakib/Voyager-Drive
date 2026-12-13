import { ObjectId } from "mongodb";
import { after } from "next/server";
import { collections, EmailOutboxDoc } from "../db";
import { getMailTransport } from "./transport";
import { env } from "../env";
import {
  inviteUserTemplate,
  otpTemplate,
  passwordResetTemplate,
  shareInviteTemplate,
  securityAlertTemplate,
} from "./templates";

function resolveEmailSender(rawFrom: string): string {
  const trimmed = rawFrom.trim();
  if (!trimmed) return "VoyagerDrive <no-reply@example.com>";
  if (/^[^<>\s]+@[^<>\s]+$/.test(trimmed)) {
    return `VoyagerDrive <${trimmed}>`;
  }
  return trimmed.replace(/custom\s*drive/gi, "VoyagerDrive");
}

function extractEmailParts(formattedFrom: string): { email: string; domain: string } {
  const match = formattedFrom.match(/<([^<>\s]+@[^<>\s]+)>/);
  const email = match ? match[1] : formattedFrom;
  const domain = email.includes("@") ? email.split("@")[1] : "voyagerdrive.local";
  return { email, domain };
}

export type EmailTemplateName =
  | "user_invite"
  | "otp"
  | "password_reset"
  | "share_invite"
  | "security_alert";

let isProcessingOutbox = false;

export async function enqueueEmail(
  to: string,
  template: EmailTemplateName,
  payload: Record<string, unknown>
): Promise<ObjectId> {
  const outboxCol = await collections.emailOutbox();
  const doc: EmailOutboxDoc = {
    _id: new ObjectId(),
    to,
    template,
    payload,
    status: "queued",
    attempts: 0,
    nextAttemptAt: new Date(),
    createdAt: new Date(),
  };

  await outboxCol.insertOne(doc);
  // Schedule delivery using Next `after()` on Vercel Serverless so lambda does not freeze mid-SMTP
  if (process.env.NODE_ENV !== "test") {
    try {
      after(async () => {
        await processOutbox().catch((e) => console.error("Scheduled outbox error:", e));
      });
    } catch {
      processOutbox().catch((e) => console.error("Immediate outbox error:", e));
    }
  } else {
    processOutbox().catch((e) => console.error("Immediate outbox error:", e));
  }
  return doc._id;
}

export async function processOutbox(): Promise<{ processed: number; sent: number; failed: number }> {
  if (isProcessingOutbox) {
    return { processed: 0, sent: 0, failed: 0 };
  }
  isProcessingOutbox = true;
  try {
    const outboxCol = await collections.emailOutbox();
    const now = new Date();
    const sendingStaleCutoff = new Date(now.getTime() - 2 * 60 * 1000);

    // Claim queued, retryable failed, OR stale "sending" items whose previous lambda/process crashed
    const pending = await outboxCol
      .find({
        attempts: { $lt: 5 },
        $or: [
          { status: { $in: ["queued", "failed"] }, nextAttemptAt: { $lte: now } },
          { status: "sending", sendingAt: { $lte: sendingStaleCutoff } },
          { status: "sending", sendingAt: { $exists: false }, nextAttemptAt: { $lte: sendingStaleCutoff } },
        ],
      })
      .limit(20)
      .toArray();

    let sent = 0;
    let failed = 0;
    const transport = getMailTransport();

    for (const candidate of pending) {
      const claimTime = new Date();
      // Atomically claim item so concurrent ticks do not send duplicates
      const item = await outboxCol.findOneAndUpdate(
        {
          _id: candidate._id,
          attempts: { $lt: 5 },
          $or: [
            { status: { $in: ["queued", "failed"] } },
            { status: "sending", sendingAt: { $lte: sendingStaleCutoff } },
            { status: "sending", sendingAt: { $exists: false }, nextAttemptAt: { $lte: sendingStaleCutoff } },
          ],
        },
        { $set: { status: "sending", sendingAt: claimTime } },
        { returnDocument: "after" }
      );
      if (!item) continue;

      try {
        let emailContent: { subject: string; text: string; html: string };

        switch (item.template) {
          case "user_invite":
            emailContent = inviteUserTemplate(
              item.payload as Parameters<typeof inviteUserTemplate>[0]
            );
            break;
          case "otp":
            emailContent = otpTemplate(item.payload as Parameters<typeof otpTemplate>[0]);
            break;
          case "password_reset":
            emailContent = passwordResetTemplate(
              item.payload as Parameters<typeof passwordResetTemplate>[0]
            );
            break;
          case "share_invite":
            emailContent = shareInviteTemplate(
              item.payload as Parameters<typeof shareInviteTemplate>[0]
            );
            break;
          case "security_alert":
            emailContent = securityAlertTemplate(
              item.payload as Parameters<typeof securityAlertTemplate>[0]
            );
            break;
          default:
            throw new Error(`Unknown email template: ${item.template}`);
        }

        const fromAddress = resolveEmailSender(env.SMTP_FROM);
        const { email: senderEmail, domain: senderDomain } = extractEmailParts(fromAddress);

        await transport.sendMail({
          from: fromAddress,
          replyTo: senderEmail,
          to: item.to,
          subject: emailContent.subject,
          text: emailContent.text,
          html: emailContent.html,
          messageId: `<${item._id.toString()}.${Date.now()}@${senderDomain}>`,
          headers: {
            "X-Entity-Ref-ID": item._id.toString(),
            "X-Auto-Response-Suppress": "OOF, AutoReply",
          },
        });

        await outboxCol.updateOne(
          { _id: item._id },
          { $set: { status: "sent", attempts: item.attempts + 1 }, $unset: { sendingAt: "" } }
        );
        sent++;
      } catch (err: unknown) {
        const attempts = item.attempts + 1;
        const errMessage = err instanceof Error ? err.message : String(err);
        console.error(`[outbox] Delivery failed (attempt ${attempts}/5, template=${item.template}):`, errMessage);
        // Exponential backoff from current completion time
        const nextDelayMs = Math.pow(2, attempts) * 30 * 1000;
        const nextAttemptAt = new Date(Date.now() + nextDelayMs);

        await outboxCol.updateOne(
          { _id: item._id },
          {
            $set: {
              status: attempts >= 5 ? "failed" : "queued",
              attempts,
              nextAttemptAt,
              lastError: errMessage,
            },
            $unset: { sendingAt: "" },
          }
        );
        failed++;
      }
    }

    return { processed: pending.length, sent, failed };
  } finally {
    isProcessingOutbox = false;
  }
}
