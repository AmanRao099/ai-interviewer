import { createHash, timingSafeEqual } from "node:crypto";

/** Compare fixed-size digests so even differing credential lengths take this path. */
export function validServiceAuth(header: string | null, secret: string): boolean {
  const match = /^Bearer ([^\s]+)$/i.exec(header ?? "");
  const supplied = match?.[1] ?? "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const equal = timingSafeEqual(digest(supplied), digest(secret));
  return Boolean(secret && supplied && equal);
}
