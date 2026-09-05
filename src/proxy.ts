import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { rateLimitRequest } from "@/server/rate-limit";
import { HttpError } from "@/server/http";
import { NextResponse } from "next/server";

/**
 * The candidate-facing interview flow is deliberately unauthenticated — the
 * invite token IS the credential. Everything under /dashboard requires a signed
 * in user with an active organization.
 */
const isPublicRoute = createRouteMatcher([
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/interview/(.*)",
  "/api/interview/(.*)",
  "/api/webhooks/(.*)",
  "/api/internal/(.*)", // guarded by INTERNAL_API_SECRET, not by session auth
  "/api/cron/(.*)", // guarded by CRON_SECRET, not by session auth
]);

export default clerkMiddleware(
  async (auth, req) => {
    if (req.nextUrl.pathname.startsWith("/interview/")) {
      try { await rateLimitRequest(req, "candidate-page", undefined, 120); }
      catch (error) { return new NextResponse(error instanceof HttpError ? error.message : "Temporarily unavailable", { status: error instanceof HttpError ? error.status : 503, headers: { "Retry-After": "60" } }); }
    }
    if (isPublicRoute(req)) return NextResponse.next();

    // `auth.protect()` answers a signed-out page request with a 404 to hide the
    // route's existence. For a product where /dashboard is public knowledge that
    // is just a confusing dead end, so redirect to sign-in explicitly.
    const { userId, redirectToSignIn } = await auth();
    if (!userId) return redirectToSignIn({ returnBackUrl: req.url });

    return NextResponse.next();
  },
  // This workstation's NTP traffic is blocked and its clock is about 18 seconds
  // behind Clerk. Tolerate that only in local development; production retains
  // Clerk's stricter default verification window.
  process.env.NODE_ENV === "development" ? { clockSkewInMs: 30_000 } : {},
);

export const config = {
  matcher: [
    // Skip Next internals and static files unless referenced in search params.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
