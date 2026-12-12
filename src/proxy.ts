import { NextResponse, type NextRequest } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { isClerkConfigured } from "@/lib/clerk/is-clerk-configured";
import { isAcceptanceE2EEnabled } from "@/lib/acceptance/acceptance-mode";

/**
 * Hosted path: Clerk middleware with `/api` protection.
 * Keyless / acceptance E2E: pass-through so local-first guest UX can boot
 * without Clerk secrets (see `.env.example`).
 */
const clerkProtected = clerkMiddleware(async (auth, req) => {
  if (req.nextUrl.pathname.startsWith("/api")) {
    if (isAcceptanceE2EEnabled()) {
      return NextResponse.next();
    }
    await auth.protect();
  }
});

function keylessMiddleware(_req: NextRequest) {
  return NextResponse.next();
}

export default isClerkConfigured() ? clerkProtected : keylessMiddleware;

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
