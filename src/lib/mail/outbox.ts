import { ObjectId } from "mongodb";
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

export async function enqueueEmail(
  to: string,
  template: EmailTemplateName,
  payload: Record<string, any>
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
  // Dispatch immediately without waiting for 30s background tick
  processOutbox().catch((e) => console.error("Immediate outbox error:", e));
  return doc._id;
}

export async function processOutbox(): Promise<{ processed: number; sent: number; failed: number }> {
  const outboxCol = await collections.emailOutbox();
  const now = new Date();

  const pending = await outboxCol
    .find({
      status: { $in: ["queued", "failed"] },
      attempts: { $lt: 5 },
      nextAttemptAt: { $lte: now },
    })
    .limit(20)
    .toArray();

  let sent = 0;
  let failed = 0;
  const transport = getMailTransport();

  for (const candidate of pending) {
    // Atomically claim item so concurrent immediate + timer ticks do not send duplicates
    const item = await outboxCol.findOneAndUpdate(
      {
        _id: candidate._id,
        status: { $in: ["queued", "failed"] },
        attempts: { $lt: 5 },
      },
      { $set: { status: "sending" } },
      { returnDocument: "after" }
    );
    if (!item) continue;

    try {
      let emailContent: { subject: string; text: string; html: string };

      switch (item.template) {
        case "user_invite":
          emailContent = inviteUserTemplate(item.payload as any);
          break;
        case "otp":
          emailContent = otpTemplate(item.payload as any);
          break;
        case "password_reset":
          emailContent = passwordResetTemplate(item.payload as any);
          break;
        case "share_invite":
          emailContent = shareInviteTemplate(item.payload as any);
          break;
        case "security_alert":
          emailContent = securityAlertTemplate(item.payload as any);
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
        { $set: { status: "sent", attempts: item.attempts + 1 } }
      );
      sent++;
    } catch (err: any) {
      const attempts = item.attempts + 1;
      // Exponential backoff: 2^attempts * 30 seconds
      const nextDelayMs = Math.pow(2, attempts) * 30 * 1000;
      const nextAttemptAt = new Date(now.getTime() + nextDelayMs);

      await outboxCol.updateOne(
        { _id: item._id },
        {
          $set: {
            status: attempts >= 5 ? "failed" : "queued",
            attempts,
            nextAttemptAt,
            lastError: err instanceof Error ? err.message : String(err),
          },
        }
      );
      failed++;
    }
  }

  return { processed: pending.length, sent, failed };
}
