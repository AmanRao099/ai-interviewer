import { MemberRole } from "@prisma/client";

export function mapClerkRole(role: string | null | undefined): MemberRole {
  switch (role) {
    case "org:owner": return MemberRole.OWNER;
    case "org:admin": return MemberRole.ADMIN;
    case "org:recruiter": return MemberRole.RECRUITER;
    case "org:member":
    case "org:viewer":
    default: return MemberRole.VIEWER;
  }
}

const ranks: Record<MemberRole, number> = { VIEWER: 0, RECRUITER: 1, ADMIN: 2, OWNER: 3 };
export function hasRole(role: MemberRole, minimum: MemberRole): boolean {
  return Object.hasOwn(ranks, role) && Object.hasOwn(ranks, minimum) && ranks[role] >= ranks[minimum];
}

export function canEvaluate(session: { status: string; endedAt: Date | null }): boolean {
  return session.endedAt !== null && ["PROCESSING", "COMPLETED", "FAILED"].includes(session.status);
}

export function publicRoomMetadata(sessionId: string): string {
  return JSON.stringify({ sessionId, configVersion: 1 });
}
