import type { PendingSignIn } from "@/lib/vercel-connection";

/** Holds the sign-in in progress (state, PKCE verifier) between start and callback. */
export const PENDING_COOKIE = "rox_vercel_signin";
export const PENDING_PATH = "/api/connections/vercel";

export function readPending(request: Request): PendingSignIn | null {
  const raw = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((part) => part.startsWith(`${PENDING_COOKIE}=`))
    ?.slice(PENDING_COOKIE.length + 1);
  if (!raw) return null;
  try {
    return JSON.parse(decodeURIComponent(raw)) as PendingSignIn;
  } catch {
    return null;
  }
}
