import { NextResponse } from "next/server";
import { Webhook } from "svix";
import { MemberRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { serverEnv } from "@/lib/env";
import { slugify } from "@/lib/utils";
import {
  claimWebhookEvent,
  completeWebhookEvent,
  failWebhookEvent,
} from "@/server/webhook-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Keeps Postgres in sync with Clerk. `src/server/auth.ts` also provisions
 * lazily on first request, so this webhook is the durable path for updates
 * and deletions rather than the only path for creation.
 */
export async function POST(req: Request) {
  const secret = serverEnv().CLERK_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ ok: false, error: "Webhook not configured" }, { status: 501 });
  }

  const raw = await req.text();
  const headers = {
    "svix-id": req.headers.get("svix-id") ?? "",
    "svix-timestamp": req.headers.get("svix-timestamp") ?? "",
    "svix-signature": req.headers.get("svix-signature") ?? "",
  };

  let event: { type: string; data: Record<string, unknown> };
  try {
    event = new Webhook(secret).verify(raw, headers) as typeof event;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid signature" }, { status: 401 });
  }

  const eventId = headers["svix-id"];
  const claim = await claimWebhookEvent({
    source: "clerk",
    eventId,
    type: event.type,
    payload: JSON.parse(raw),
  });
  if (claim.status === "duplicate") {
    return NextResponse.json({ ok: true, duplicate: true });
  }
  if (claim.status === "busy") {
    return NextResponse.json({ ok: false, error: "Event is already processing" }, { status: 409 });
  }

  try {
    const data = event.data;

  switch (event.type) {
    case "user.created":
    case "user.updated": {
      const clerkUserId = str(data.id);
      const email = primaryEmail(data);
      if (clerkUserId && email) {
        await prisma.user.upsert({
          where: { clerkUserId },
          create: {
            clerkUserId,
            email,
            name: fullName(data),
            avatarUrl: str(data.image_url),
          },
          update: { email, name: fullName(data), avatarUrl: str(data.image_url) },
        });
      }
      break;
    }

    case "organization.created":
    case "organization.updated": {
      const clerkOrgId = str(data.id);
      const name = str(data.name) ?? "Untitled";
      if (clerkOrgId) {
        await prisma.organization.upsert({
          where: { clerkOrgId },
          create: {
            clerkOrgId,
            name,
            slug: `${slugify(name)}-${clerkOrgId.slice(-6).toLowerCase()}`,
            logoUrl: str(data.image_url),
          },
          update: { name, logoUrl: str(data.image_url) },
        });
      }
      break;
    }

    case "organizationMembership.created":
    case "organizationMembership.updated": {
      await syncMembership(data);
      break;
    }

    case "organizationMembership.deleted": {
      const orgId = str((data.organization as Record<string, unknown> | undefined)?.id);
      const userId = str(
        (data.public_user_data as Record<string, unknown> | undefined)?.user_id,
      );
      if (orgId && userId) {
        const org = await prisma.organization.findUnique({ where: { clerkOrgId: orgId } });
        const user = await prisma.user.findUnique({ where: { clerkUserId: userId } });
        if (org && user) {
          await prisma.membership.deleteMany({
            where: { organizationId: org.id, userId: user.id },
          });
        }
      }
      break;
    }

    // Cascades remove templates, sessions and reports via the schema.
    case "organization.deleted": {
      const clerkOrgId = str(data.id);
      if (clerkOrgId) {
        await prisma.organization.deleteMany({ where: { clerkOrgId } });
      }
      break;
    }

    case "user.deleted": {
      const clerkUserId = str(data.id);
      if (clerkUserId) {
        await prisma.user.deleteMany({ where: { clerkUserId } });
      }
      break;
    }

    default:
      break;
  }

    await completeWebhookEvent("clerk", eventId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    await failWebhookEvent("clerk", eventId, error).catch(console.error);
    return NextResponse.json({ ok: false, error: "Webhook processing failed" }, { status: 500 });
  }
}

async function syncMembership(data: Record<string, unknown>) {
  const orgData = data.organization as Record<string, unknown> | undefined;
  const userData = data.public_user_data as Record<string, unknown> | undefined;

  const clerkOrgId = str(orgData?.id);
  const clerkUserId = str(userData?.user_id);
  if (!clerkOrgId || !clerkUserId) return;

  const orgName = str(orgData?.name) ?? "Untitled";
  const organization = await prisma.organization.upsert({
    where: { clerkOrgId },
    create: {
      clerkOrgId,
      name: orgName,
      slug: `${slugify(orgName)}-${clerkOrgId.slice(-6).toLowerCase()}`,
    },
    update: { name: orgName },
  });

  const email = str(userData?.identifier);
  const user = await prisma.user.upsert({
    where: { clerkUserId },
    create: {
      clerkUserId,
      email: email ?? `${clerkUserId}@placeholder.local`,
      name: [str(userData?.first_name), str(userData?.last_name)].filter(Boolean).join(" ") || null,
      avatarUrl: str(userData?.image_url),
    },
    update: {},
  });

  const role =
    str(data.role) === "org:admin"
      ? MemberRole.ADMIN
      : str(data.role) === "org:owner"
        ? MemberRole.OWNER
        : str(data.role) === "org:viewer"
          ? MemberRole.VIEWER
          : MemberRole.RECRUITER;

  await prisma.membership.upsert({
    where: { userId_organizationId: { userId: user.id, organizationId: organization.id } },
    create: { userId: user.id, organizationId: organization.id, role },
    update: { role },
  });
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function fullName(data: Record<string, unknown>): string | null {
  const name = [str(data.first_name), str(data.last_name)].filter(Boolean).join(" ");
  return name || null;
}

function primaryEmail(data: Record<string, unknown>): string | null {
  const addresses = data.email_addresses;
  if (!Array.isArray(addresses)) return null;

  const primaryId = str(data.primary_email_address_id);
  const match =
    addresses.find(
      (a) => typeof a === "object" && a !== null && (a as { id?: string }).id === primaryId,
    ) ?? addresses[0];

  if (typeof match !== "object" || match === null) return null;
  return str((match as { email_address?: unknown }).email_address);
}
