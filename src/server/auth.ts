import "server-only";
import { auth, clerkClient, currentUser } from "@clerk/nextjs/server";
import { MemberRole, type Organization, type User } from "@prisma/client";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/utils";

/**
 * Clerk owns identity; Postgres owns the domain. This module is the only
 * bridge between them. Every dashboard query must go through `requireOrg()` so
 * `organizationId` scoping is impossible to forget.
 */

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code: "UNAUTHENTICATED" | "NO_ORG" | "FORBIDDEN",
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface OrgContext {
  user: User;
  organization: Organization;
  role: MemberRole;
}

const ROLE_RANK: Record<MemberRole, number> = {
  VIEWER: 0,
  RECRUITER: 1,
  ADMIN: 2,
  OWNER: 3,
};

/**
 * Mirrors the current Clerk user into Postgres. Called on every authenticated
 * request path because the Clerk webhook is eventually consistent and a brand
 * new user would otherwise hit a missing row on their first page load.
 */
export async function syncCurrentUser(): Promise<User | null> {
  const { userId } = await auth();
  if (!userId) return null;

  const existing = await prisma.user.findUnique({ where: { clerkUserId: userId } });
  if (existing) return existing;

  const clerkUser = await currentUser();
  if (!clerkUser) return null;

  const email = clerkUser.primaryEmailAddress?.emailAddress;
  if (!email) throw new AuthError("Clerk user has no primary email", "UNAUTHENTICATED");

  return prisma.user.upsert({
    where: { clerkUserId: userId },
    create: {
      clerkUserId: userId,
      email,
      name: [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") || null,
      avatarUrl: clerkUser.imageUrl,
    },
    update: { email, avatarUrl: clerkUser.imageUrl },
  });
}

/**
 * Resolves the active Clerk organization to a local one, provisioning it (and
 * the caller's membership) on first sight. Throws rather than redirects so it
 * is usable from both server components and route handlers.
 */
export async function getOrgContext(): Promise<OrgContext> {
  const { userId, orgId, orgSlug, orgRole } = await auth();
  if (!userId) throw new AuthError("Not signed in", "UNAUTHENTICATED");

  const user = await syncCurrentUser();
  if (!user) throw new AuthError("Not signed in", "UNAUTHENTICATED");

  if (!orgId) throw new AuthError("No active organization selected", "NO_ORG");

  let organization = await prisma.organization.findUnique({ where: { clerkOrgId: orgId } });

  if (!organization) {
    // `auth()` exposes the slug but not the display name, and a Clerk slug is
    // uniquified with a numeric suffix ("acme-1785946089287582400"). Showing
    // that in the dashboard header looks broken, so fetch the real name.
    const name = (await fetchOrgName(orgId)) ?? orgSlug ?? `org-${orgId.slice(-6)}`;
    organization = await prisma.organization.create({
      data: {
        clerkOrgId: orgId,
        name,
        slug: orgSlug ?? `${slugify(name)}-${orgId.slice(-6).toLowerCase()}`,
      },
    });
  }

  const role = mapClerkRole(orgRole);

  const membership = await prisma.membership.upsert({
    where: { userId_organizationId: { userId: user.id, organizationId: organization.id } },
    create: { userId: user.id, organizationId: organization.id, role },
    update: { role },
  });

  return { user, organization, role: membership.role };
}

/** Server-component variant: sends the visitor somewhere useful instead of throwing. */
export async function requireOrg(): Promise<OrgContext> {
  try {
    return await getOrgContext();
  } catch (error) {
    if (error instanceof AuthError && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    if (error instanceof AuthError && error.code === "NO_ORG") redirect("/onboarding");
    throw error;
  }
}

export function assertRole(ctx: OrgContext, minimum: MemberRole): void {
  if (ROLE_RANK[ctx.role] < ROLE_RANK[minimum]) {
    throw new AuthError(
      `Requires ${minimum} or higher; you are ${ctx.role}`,
      "FORBIDDEN",
    );
  }
}

/**
 * Best-effort lookup of the organization's display name. A failure here must
 * not block provisioning — the caller falls back to the slug.
 */
async function fetchOrgName(clerkOrgId: string): Promise<string | null> {
  try {
    const client = await clerkClient();
    const org = await client.organizations.getOrganization({ organizationId: clerkOrgId });
    return org.name || null;
  } catch {
    return null;
  }
}

function mapClerkRole(orgRole: string | null | undefined): MemberRole {
  switch (orgRole) {
    case "org:admin":
      return MemberRole.ADMIN;
    case "org:owner":
      return MemberRole.OWNER;
    case "org:viewer":
      return MemberRole.VIEWER;
    default:
      return MemberRole.RECRUITER;
  }
}
