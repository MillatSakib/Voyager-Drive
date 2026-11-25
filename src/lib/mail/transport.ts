import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env";

let transporter: Transporter | null = null;

export function getMailTransport(): Transporter {
  if (transporter) return transporter;

  if (!env.SMTP_HOST) {
    // Development fallback: stream / json transport for testing/mocking
    transporter = nodemailer.createTransport({
      jsonTransport: true,
    });
    return transporter;
  }

  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    requireTLS: env.SMTP_REQUIRE_TLS,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: env.SMTP_USER
      ? {
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
        }
      : undefined,
  });

  return transporter;
}
