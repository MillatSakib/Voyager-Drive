import { describe, it, expect } from "vitest";
import {
  inviteUserTemplate,
  otpTemplate,
  passwordResetTemplate,
  shareInviteTemplate,
  securityAlertTemplate,
} from "../src/lib/mail/templates";

describe("Professional Email Templates & Gmail Deliverability", () => {
  const templates = [
    () => inviteUserTemplate({ name: "Sakib", inviteUrl: "https://voyager-drive.vercel.app/invite/abc" }),
    () => otpTemplate({ code: "482910", purpose: "logging in to your VoyagerDrive account" }),
    () => passwordResetTemplate({ resetUrl: "https://voyager-drive.vercel.app/reset/xyz" }),
    () =>
      shareInviteTemplate({
        inviterName: "O'Brien & Co",
        nodeName: 'Q1 & Q2 "Report".pdf',
        shareUrl: "https://voyager-drive.vercel.app/s/token123",
        message: "Please review this <urgent> doc",
      }),
    () =>
      securityAlertTemplate({
        title: "Password Changed",
        message: "Your VoyagerDrive password was updated.",
        ip: "203.0.113.10",
        time: "Wed, 25 Nov 2026 12:00:00 GMT",
      }),
  ];

  it("produces complete DOCTYPE HTML, balanced plain-text, and VoyagerDrive branding across all templates", () => {
    for (const build of templates) {
      const mail = build();
      expect(mail.subject.length).toBeGreaterThan(5);
      expect(mail.subject).not.toMatch(/custom\s*drive/i);
      expect(mail.subject).not.toMatch(/&quot;|&#039;|&amp;/);

      expect(mail.text).toContain("VoyagerDrive");
      expect(mail.text).not.toMatch(/custom\s*drive/i);

      expect(mail.html).toContain("<!DOCTYPE html>");
      expect(mail.html).toContain("Voyager");
      expect(mail.html).toContain("Drive");
      expect(mail.html).not.toMatch(/custom\s*drive/i);
      // No external tracking images or remote image tags that trigger Gmail warnings
      expect(mail.html).not.toMatch(/<img\b/i);
    }
  });

  it("safely escapes HTML in message bodies and rejects non-http links while keeping plain text unescaped", () => {
    const shared = shareInviteTemplate({
      inviterName: "O'Brien & Co",
      nodeName: '<script>alert(1)</script> & "Docs"',
      shareUrl: "javascript:alert(1)",
      message: "Hello <img src=x onerror=alert(1)>",
    });

    expect(shared.subject).toBe('O\'Brien & Co shared "<script>alert(1)</script> & "Docs"" on VoyagerDrive');
    expect(shared.html).not.toContain("<script>");
    expect(shared.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(shared.html).not.toContain('href="javascript:');
  });
});
