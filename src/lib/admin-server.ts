import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  ADMIN_SESSION_COOKIE_NAME,
  verifyAdminSessionWithStore,
  type AdminSession,
} from "@/lib/admin-auth";

/**
 * Reads and verifies the current admin session from Next.js request cookies
 * and server-side Redis session state. Fails closed if missing, expired,
 * malformed, revoked, or if Redis is unavailable.
 */
export async function getAdminSession(): Promise<AdminSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const result = await verifyAdminSessionWithStore(token);
  return result.valid ? result.session : null;
}

/**
 * Enforces admin authentication in Server Components.
 * Redirects unauthenticated requests to /admin/login.
 */
export async function requireAdminSession(): Promise<AdminSession> {
  const session = await getAdminSession();
  if (!session) {
    redirect("/admin/login");
  }
  return session;
}
