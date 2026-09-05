import { createHash } from "node:crypto";
import "server-only";
import { Resend } from "resend";
import { prisma } from "@/lib/prisma";
import { serverEnv } from "@/lib/env";

/**
 * Transactional email. Every send is logged to `EmailLog` so a recruiter can
 * see whether an invite actually left the building.
 *
 * Sends never throw into the caller's happy path — an invite link that exists
 * but was not emailed is recoverable (copy the link); a 500 on invite creation
 * is not.
 */

let client: Resend | null = null;
function resend(): Resend | null {
  const key = serverEnv().RESEND_API_KEY;
  if (!key) return null;
  client ??= new Resend(key);
  return client;
}

interface SendArgs {
  to: string;
  subject: string;
  html: string;
  template: string;
  sessionId?: string;
  idempotencyKey?: string;
}

async function send({ to, subject, html, template, sessionId, idempotencyKey }: SendArgs) {
  const api = resend();

  if (!api) {
    await prisma.emailLog.create({
      data: { to, subject, template, sessionId, error: "RESEND_API_KEY not configured" },
    });
    return { ok: false as const, error: "Email is not configured" };
  }

  try {
    const { data, error } = await api.emails.send({
      from: serverEnv().EMAIL_FROM,
      to,
      subject,
      html,
    }, { idempotencyKey });

    await prisma.emailLog.create({
      data: {
        to,
        subject,
        template,
        sessionId,
        providerId: data?.id ?? null,
        error: error?.message ?? null,
      },
    });

    return error ? { ok: false as const, error: error.message } : { ok: true as const };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.emailLog.create({
      data: { to, subject, template, sessionId, error: message },
    });
    return { ok: false as const, error: message };
  }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

function layout(opts: { brandColor: string; orgName: string; body: string }) {
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
        <tr><td style="height:4px;background:${safeColor(opts.brandColor)};"></td></tr>
        <tr><td style="padding:32px;color:#111827;font-size:15px;line-height:1.6;">
          ${opts.body}
        </td></tr>
        <tr><td style="padding:20px 32px;background:#f9fafb;color:#6b7280;font-size:12px;border-top:1px solid #e5e7eb;">
          Sent by ${escapeHtml(opts.orgName)} via AI Video Interviewer.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function button(href: string, label: string, color: string) {
  return `<a href="${escapeHtml(safeUrl(href))}" style="display:inline-block;background:${safeColor(color)};color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-size:15px;">${label}</a>`;
}

export async function sendInterviewInvite(args: {
  to: string;
  candidateName: string;
  orgName: string;
  roleTitle: string;
  durationMinutes: number;
  inviteUrl: string;
  expiresAt: Date;
  brandColor?: string | null;
  sessionId: string;
}) {
  const color = args.brandColor ?? "#4f46e5";
  const expires = args.expiresAt.toUTCString();

  const body = `
    <h1 style="margin:0 0 16px;font-size:20px;">Your interview for ${escapeHtml(args.roleTitle)}</h1>
    <p style="margin:0 0 16px;">Hi ${escapeHtml(args.candidateName)},</p>
    <p style="margin:0 0 16px;">${escapeHtml(args.orgName)} has invited you to a ${args.durationMinutes}-minute video interview conducted by an AI interviewer. You can take it whenever you're ready — no scheduling needed.</p>
    <p style="margin:0 0 24px;"><strong>Before you start:</strong> use a quiet room, a stable connection, and a browser with camera and microphone access (Chrome, Edge, or Safari).</p>
    <p style="margin:0 0 24px;">${button(args.inviteUrl, "Start interview", color)}</p>
    <p style="margin:0 0 8px;color:#6b7280;font-size:13px;">This link is unique to you and expires on ${expires}.</p>
    <p style="margin:0;color:#6b7280;font-size:13px;">If the button doesn't work, paste this into your browser:<br><span style="word-break:break-all;">${escapeHtml(args.inviteUrl)}</span></p>
  `;

  return send({
    to: args.to,
    subject: `Interview invitation: ${args.roleTitle} at ${args.orgName}`,
    html: layout({ brandColor: color, orgName: args.orgName, body }),
    template: "interview_invite",
    idempotencyKey: createHash("sha256").update(`${args.sessionId}:${args.expiresAt.toISOString()}`).digest("hex"),
    sessionId: args.sessionId,
  });
}

export async function sendReportReadyNotice(args: {
  to: string;
  recruiterName: string | null;
  candidateName: string;
  roleTitle: string;
  overallScore: number | null;
  recommendation: string | null;
  reportUrl: string;
  brandColor?: string | null;
  orgName: string;
  sessionId: string;
}) {
  const color = args.brandColor ?? "#4f46e5";
  const body = `
    <h1 style="margin:0 0 16px;font-size:20px;">Interview report ready</h1>
    <p style="margin:0 0 16px;">Hi ${escapeHtml(args.recruiterName ?? "there")},</p>
    <p style="margin:0 0 16px;"><strong>${escapeHtml(args.candidateName)}</strong> finished the ${escapeHtml(args.roleTitle)} interview.</p>
    <p style="margin:0 0 24px;">Overall score: <strong>${args.overallScore?.toFixed(1) ?? "—"}/10</strong> &nbsp;·&nbsp; Recommendation: <strong>${escapeHtml(args.recommendation ?? "—")}</strong></p>
    <p style="margin:0 0 8px;">${button(args.reportUrl, "View full report", color)}</p>
  `;

  return send({
    to: args.to,
    subject: `Report ready: ${args.candidateName} — ${args.roleTitle}`,
    html: layout({ brandColor: color, orgName: args.orgName, body }),
    template: "report_ready",
    idempotencyKey: `report-${args.sessionId}`,
    sessionId: args.sessionId,
  });
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function safeColor(value: string): string { return /^#[0-9a-f]{6}$/i.test(value) ? value : "#4f46e5"; }
function safeUrl(value: string): string {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("Invalid email link");
  return url.toString();
}
