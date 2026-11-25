function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function inviteUserTemplate(data: { name: string; inviteUrl: string }) {
  const safeName = escapeHtml(data.name || "there");
  const safeUrl = escapeHtml(data.inviteUrl);
  return {
    subject: "You're invited to join VoyagerDrive",
    text: `Hello ${safeName},\n\nYou have been invited to join VoyagerDrive. Click the link below to accept your invitation and set up your account:\n\n${data.inviteUrl}\n\nThis link expires in 48 hours.`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
        <h2 style="margin-bottom: 16px;">Welcome to VoyagerDrive</h2>
        <p>Hello <strong>${safeName}</strong>,</p>
        <p>You have been invited to join VoyagerDrive. Click the button below to accept your invitation:</p>
        <div style="margin: 24px 0;">
          <a href="${safeUrl}" style="background-color: #000; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500; display: inline-block;">Accept Invitation</a>
        </div>
        <p style="color: #666; font-size: 13px;">This invitation will expire in 48 hours.</p>
      </div>
    `,
  };
}

export function otpTemplate(data: { code: string; purpose: string }) {
  const safeCode = escapeHtml(data.code);
  const safePurpose = escapeHtml(data.purpose);
  return {
    subject: `VoyagerDrive — Your verification code: ${safeCode}`,
    text: `Your VoyagerDrive verification code for ${safePurpose} is: ${safeCode}\n\nThis code expires in 10 minutes. If you did not request this, please ignore this email.`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
        <p style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #dc2626; margin: 0 0 8px;">VoyagerDrive</p>
        <h2 style="margin-top: 0;">Verification Code</h2>
        <p>Use the following 6-digit code for <strong>${safePurpose}</strong>:</p>
        <div style="margin: 24px 0; background-color: #f4f4f5; padding: 16px; border-radius: 8px; text-align: center;">
          <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; font-family: monospace;">${safeCode}</span>
        </div>
        <p style="color: #666; font-size: 13px;">This code will expire in 10 minutes. If you did not request this code, you can safely ignore this email.</p>
      </div>
    `,
  };
}

export function passwordResetTemplate(data: { resetUrl: string }) {
  const safeUrl = escapeHtml(data.resetUrl);
  return {
    subject: "Reset your VoyagerDrive password",
    text: `Click the link below to reset your VoyagerDrive password:\n\n${data.resetUrl}\n\nThis link expires in 30 minutes. If you did not request this, please secure your account.`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
        <p style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #dc2626; margin: 0 0 8px;">VoyagerDrive</p>
        <h2 style="margin-top: 0;">Password Reset Request</h2>
        <p>We received a request to reset your VoyagerDrive password. Click the button below to choose a new password:</p>
        <div style="margin: 24px 0;">
          <a href="${safeUrl}" style="background-color: #000; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500; display: inline-block;">Reset Password</a>
        </div>
        <p style="color: #666; font-size: 13px;">This link will expire in 30 minutes. If you did not make this request, you should check your account security immediately.</p>
      </div>
    `,
  };
}

export function shareInviteTemplate(data: { inviterName: string; nodeName: string; shareUrl: string; message?: string }) {
  const safeInviter = escapeHtml(data.inviterName);
  const safeNode = escapeHtml(data.nodeName);
  const safeUrl = escapeHtml(data.shareUrl);
  const safeMessage = data.message ? `<blockquote style="border-left: 3px solid #ccc; margin: 12px 0; padding-left: 12px; color: #555;">${escapeHtml(data.message)}</blockquote>` : "";

  return {
    subject: `${safeInviter} shared "${safeNode}" with you`,
    text: `${safeInviter} has shared "${data.nodeName}" with you on VoyagerDrive.\n\nAccess it here: ${data.shareUrl}`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
        <h2>Item Shared With You</h2>
        <p><strong>${safeInviter}</strong> shared <strong>"${safeNode}"</strong> with you.</p>
        ${safeMessage}
        <div style="margin: 24px 0;">
          <a href="${safeUrl}" style="background-color: #000; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500; display: inline-block;">Open Item</a>
        </div>
      </div>
    `,
  };
}

export function securityAlertTemplate(data: { title: string; message: string; ip: string; time: string }) {
  const safeTitle = escapeHtml(data.title);
  const safeMsg = escapeHtml(data.message);
  const safeIp = escapeHtml(data.ip);
  const safeTime = escapeHtml(data.time);

  return {
    subject: `VoyagerDrive Security Alert: ${safeTitle}`,
    text: `VoyagerDrive Security Alert: ${data.title}\n\n${data.message}\nIP: ${data.ip}\nTime: ${data.time}`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
        <p style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #dc2626; margin: 0 0 8px;">VoyagerDrive</p>
        <h2 style="color: #dc2626; margin-top: 0;">Security Alert</h2>
        <p><strong>${safeTitle}</strong></p>
        <p>${safeMsg}</p>
        <p style="color: #666; font-size: 13px;">IP Address: ${safeIp}<br/>Time: ${safeTime}</p>
      </div>
    `,
  };
}
