function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function sanitizeHeaderText(str: string): string {
  return String(str ?? "").replace(/[\r\n]+/g, " ").trim();
}

function safeHref(url: string): string {
  const trimmed = String(url ?? "").trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return "#";
}

interface EmailLayoutOptions {
  title: string;
  preheader: string;
  categoryLabel: string;
  heading: string;
  bodyHtml: string;
  footerReason: string;
  accentColor?: string;
}

function renderEmailLayout({
  title,
  preheader,
  categoryLabel,
  heading,
  bodyHtml,
  footerReason,
  accentColor = "#dc2626",
}: EmailLayoutOptions): string {
  const safeTitle = escapeHtml(title);
  const safePreheader = escapeHtml(preheader);
  const safeCategory = escapeHtml(categoryLabel);
  const safeHeading = escapeHtml(heading);
  const safeFooterReason = escapeHtml(footerReason);
  const year = new Date().getFullYear();

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;color:#18181b;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#f4f4f5;margin:0;padding:32px 16px;">
    <tr>
      <td align="center" valign="top">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:580px;background-color:#ffffff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:${accentColor};font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px 32px 20px 32px;border-bottom:1px solid #f4f4f5;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                <tr>
                  <td align="left" valign="middle">
                    <span style="display:inline-block;font-size:18px;font-weight:700;letter-spacing:-0.02em;color:#09090b;">Voyager<span style="color:#dc2626;">Drive</span></span>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:4px 10px;border-radius:9999px;background-color:#f4f4f5;border:1px solid #e4e4e7;font-size:11px;font-weight:600;color:#52525b;letter-spacing:0.02em;">${safeCategory}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 28px 32px;">
              <h1 style="margin:0 0 16px 0;font-size:21px;line-height:28px;font-weight:700;color:#09090b;letter-spacing:-0.01em;">${safeHeading}</h1>
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;background-color:#fafafa;border-top:1px solid #e4e4e7;">
              <p style="margin:0 0 6px 0;font-size:12px;line-height:18px;color:#71717a;">${safeFooterReason}</p>
              <p style="margin:0;font-size:11px;line-height:16px;color:#a1a1aa;">&copy; ${year} VoyagerDrive. Encrypted Multi-Bucket Cloud Storage.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderActionButton(label: string, url: string): string {
  const safeLabel = escapeHtml(label);
  const href = safeHref(url);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
  <tr>
    <td align="center" bgcolor="#dc2626" style="border-radius:10px;">
      <a href="${href}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;background-color:#dc2626;">${safeLabel}</a>
    </td>
  </tr>
</table>`;
}

function renderLinkFallback(url: string): string {
  const href = safeHref(url);
  const safeText = escapeHtml(url);
  return `<div style="margin:20px 0 0 0;padding:14px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
  <p style="margin:0 0 6px 0;font-size:12px;line-height:17px;color:#64748b;">If the button above does not work, copy and paste this URL into your browser:</p>
  <p style="margin:0;font-size:12px;line-height:18px;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;"><a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#dc2626;text-decoration:underline;">${safeText}</a></p>
</div>`;
}

export function inviteUserTemplate(data: { name: string; inviteUrl: string }) {
  const cleanName = sanitizeHeaderText(data.name || "there");
  const safeName = escapeHtml(cleanName);
  const cleanUrl = String(data.inviteUrl ?? "").trim();

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">Hello <strong>${safeName}</strong>,</p>
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">You have been invited to join <strong>VoyagerDrive</strong>. Accept your invitation below to create your password and access your encrypted cloud drive.</p>
    ${renderActionButton("Accept Invitation", cleanUrl)}
    <p style="margin:0;font-size:13px;line-height:20px;color:#52525b;">This invitation link is valid for <strong>48 hours</strong> and can only be used once.</p>
    ${renderLinkFallback(cleanUrl)}
    <p style="margin:18px 0 0 0;font-size:12px;line-height:18px;color:#71717a;">If you were not expecting this invitation, you can safely ignore this message.</p>
  `;

  return {
    subject: "Invitation to join VoyagerDrive",
    text: [
      `Hello ${cleanName},`,
      "",
      "You have been invited to join VoyagerDrive. Open the link below to accept your invitation and set up your account:",
      "",
      cleanUrl,
      "",
      "This invitation link is valid for 48 hours and can only be used once.",
      "If you were not expecting this invitation, you can safely ignore this message.",
      "",
      "— VoyagerDrive",
    ].join("\n"),
    html: renderEmailLayout({
      title: "Invitation to join VoyagerDrive",
      preheader: "Accept your invitation to set up your VoyagerDrive account (valid for 48 hours).",
      categoryLabel: "Account Invitation",
      heading: "You're invited to VoyagerDrive",
      bodyHtml,
      footerReason: "You received this email because an administrator invited you to VoyagerDrive.",
    }),
  };
}

export function otpTemplate(data: { code: string; purpose: string }) {
  const cleanCode = sanitizeHeaderText(data.code);
  const cleanPurpose = sanitizeHeaderText(data.purpose || "verifying your identity");
  const safeCode = escapeHtml(cleanCode);
  const safePurpose = escapeHtml(cleanPurpose);

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">Hello,</p>
    <p style="margin:0 0 18px 0;font-size:14px;line-height:22px;color:#3f3f46;">Use the following 6-digit verification code for <strong>${safePurpose}</strong>:</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:20px 0;">
      <tr>
        <td align="center" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:22px 16px;">
          <span style="font-size:32px;line-height:38px;font-weight:700;letter-spacing:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;color:#09090b;">${safeCode}</span>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 12px 0;font-size:13px;line-height:20px;color:#52525b;">This verification code expires in <strong>10 minutes</strong>.</p>
    <p style="margin:0;font-size:12px;line-height:18px;color:#71717a;">For your account security, never share this code with anyone. If you did not request this verification code, you can safely ignore this email.</p>
  `;

  return {
    subject: "Your VoyagerDrive verification code",
    text: [
      "Hello,",
      "",
      `Your VoyagerDrive verification code for ${cleanPurpose} is:`,
      "",
      `  ${cleanCode}`,
      "",
      "This verification code expires in 10 minutes.",
      "For your account security, never share this code with anyone. If you did not request this code, you can safely ignore this email.",
      "",
      "— VoyagerDrive",
    ].join("\n"),
    html: renderEmailLayout({
      title: "Your VoyagerDrive verification code",
      preheader: `Your VoyagerDrive verification code for ${cleanPurpose} is valid for 10 minutes.`,
      categoryLabel: "Verification Code",
      heading: "Verify your request",
      bodyHtml,
      footerReason: "You received this automated security email because a verification code was requested on VoyagerDrive.",
    }),
  };
}

export function passwordResetTemplate(data: { resetUrl: string }) {
  const cleanUrl = String(data.resetUrl ?? "").trim();

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">Hello,</p>
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">We received a request to reset the password for your <strong>VoyagerDrive</strong> account. Click the button below to choose a new password:</p>
    ${renderActionButton("Reset Password", cleanUrl)}
    <p style="margin:0;font-size:13px;line-height:20px;color:#52525b;">This link expires in <strong>30 minutes</strong>. Once your password is updated, all existing active sessions will be signed out for your protection.</p>
    ${renderLinkFallback(cleanUrl)}
    <p style="margin:18px 0 0 0;font-size:12px;line-height:18px;color:#71717a;">If you did not request a password reset, no changes have been made to your account and you can safely ignore this email.</p>
  `;

  return {
    subject: "Reset your VoyagerDrive password",
    text: [
      "Hello,",
      "",
      "We received a request to reset the password for your VoyagerDrive account. Open the link below to choose a new password:",
      "",
      cleanUrl,
      "",
      "This link expires in 30 minutes. All existing active sessions will be signed out once your password is updated.",
      "If you did not request a password reset, no changes have been made to your account and you can safely ignore this email.",
      "",
      "— VoyagerDrive",
    ].join("\n"),
    html: renderEmailLayout({
      title: "Reset your VoyagerDrive password",
      preheader: "Reset your VoyagerDrive password using this link (expires in 30 minutes).",
      categoryLabel: "Account Recovery",
      heading: "Reset your password",
      bodyHtml,
      footerReason: "You received this email because a password reset was requested for your VoyagerDrive account.",
    }),
  };
}

export function shareInviteTemplate(data: {
  inviterName: string;
  nodeName: string;
  shareUrl: string;
  message?: string;
}) {
  const cleanInviter = sanitizeHeaderText(data.inviterName || "A VoyagerDrive user");
  const cleanNode = sanitizeHeaderText(data.nodeName || "an item");
  const cleanUrl = String(data.shareUrl ?? "").trim();
  const cleanMessage = data.message ? String(data.message).trim() : "";

  const safeInviter = escapeHtml(cleanInviter);
  const safeNode = escapeHtml(cleanNode);
  const safeMessageHtml = cleanMessage
    ? `<div style="margin:16px 0;padding:12px 16px;border-left:3px solid #dc2626;background-color:#fafafa;border-radius:0 8px 8px 0;font-size:13px;line-height:20px;color:#3f3f46;">${escapeHtml(cleanMessage).replace(/\n/g, "<br/>")}</div>`
    : "";

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">Hello,</p>
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#3f3f46;"><strong>${safeInviter}</strong> shared an item with you on <strong>VoyagerDrive</strong>:</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
      <tr>
        <td style="padding:14px 16px;">
          <p style="margin:0 0 4px 0;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;">Shared Item</p>
          <p style="margin:0;font-size:14px;font-weight:600;color:#09090b;word-break:break-word;">${safeNode}</p>
        </td>
      </tr>
    </table>
    ${safeMessageHtml}
    ${renderActionButton("Open Shared Item", cleanUrl)}
    ${renderLinkFallback(cleanUrl)}
    <p style="margin:18px 0 0 0;font-size:12px;line-height:18px;color:#71717a;">Only open shared links from people you recognize and trust.</p>
  `;

  return {
    subject: `${cleanInviter} shared "${cleanNode}" on VoyagerDrive`,
    text: [
      "Hello,",
      "",
      `${cleanInviter} shared "${cleanNode}" with you on VoyagerDrive.`,
      ...(cleanMessage ? ["", `Message: "${cleanMessage}"`] : []),
      "",
      "Open the shared item here:",
      cleanUrl,
      "",
      "Only open shared links from people you recognize and trust.",
      "",
      "— VoyagerDrive",
    ].join("\n"),
    html: renderEmailLayout({
      title: `${cleanInviter} shared "${cleanNode}" on VoyagerDrive`,
      preheader: `${cleanInviter} shared "${cleanNode}" with you on VoyagerDrive.`,
      categoryLabel: "File Sharing",
      heading: "Item shared with you",
      bodyHtml,
      footerReason: "You received this notification because someone shared a file or folder with your email address on VoyagerDrive.",
    }),
  };
}

export function securityAlertTemplate(data: {
  title: string;
  message: string;
  ip: string;
  time: string;
}) {
  const cleanTitle = sanitizeHeaderText(data.title || "Account Security Update");
  const cleanMsg = String(data.message ?? "").trim();
  const cleanIp = sanitizeHeaderText(data.ip || "Unknown");
  const cleanTime = sanitizeHeaderText(data.time || new Date().toUTCString());

  const safeTitle = escapeHtml(cleanTitle);
  const safeMsg = escapeHtml(cleanMsg);
  const safeIp = escapeHtml(cleanIp);
  const safeTime = escapeHtml(cleanTime);

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;line-height:22px;color:#3f3f46;">Hello,</p>
    <p style="margin:0 0 18px 0;font-size:14px;line-height:22px;color:#3f3f46;">${safeMsg}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
      <tr>
        <td style="padding:14px 16px;border-bottom:1px solid #e2e8f0;">
          <span style="display:block;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;">Event</span>
          <span style="display:block;font-size:13px;font-weight:600;color:#09090b;margin-top:2px;">${safeTitle}</span>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #e2e8f0;">
          <span style="display:block;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;">Source / IP Address</span>
          <span style="display:block;font-size:13px;color:#18181b;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;margin-top:2px;">${safeIp}</span>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;">
          <span style="display:block;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;">Time</span>
          <span style="display:block;font-size:13px;color:#18181b;margin-top:2px;">${safeTime}</span>
        </td>
      </tr>
    </table>
    <p style="margin:0;font-size:13px;line-height:20px;color:#52525b;">If this was you, no further action is needed. If you do not recognize this activity, reset your password and review your Two-Factor Authentication settings right away.</p>
  `;

  return {
    subject: `VoyagerDrive security notice: ${cleanTitle}`,
    text: [
      "Hello,",
      "",
      `VoyagerDrive Security Notice: ${cleanTitle}`,
      "",
      cleanMsg,
      "",
      `Event: ${cleanTitle}`,
      `Source / IP: ${cleanIp}`,
      `Time: ${cleanTime}`,
      "",
      "If this was you, no further action is needed. If you do not recognize this activity, reset your password and review your Two-Factor Authentication settings right away.",
      "",
      "— VoyagerDrive",
    ].join("\n"),
    html: renderEmailLayout({
      title: `VoyagerDrive security notice: ${cleanTitle}`,
      preheader: `${cleanTitle} — Recent security activity on your VoyagerDrive account.`,
      categoryLabel: "Security Notice",
      heading: cleanTitle,
      bodyHtml,
      footerReason: "You received this mandatory security notification because an important change or event occurred on your VoyagerDrive account.",
      accentColor: "#b91c1c",
    }),
  };
}
