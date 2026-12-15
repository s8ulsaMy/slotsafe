import { randomBytes, timingSafeEqual } from "node:crypto";
import type { NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "slotsafe_session";
export const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24; // 24 hours
const SESSION_ID_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * Generates a cryptographically secure 256-bit opaque session identifier.
 */
export function generateSessionId(): string {
  return randomBytes(32).toString("base64url");
}

export function isValidSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_REGEX.test(value);
}

/**
 * Constant-time comparison of two session identifiers.
 */
export function sessionIdsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Extracts and validates the `slotsafe_session` cookie from an incoming Request.
 */
export function getSessionIdFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawValue = part.slice(eqIdx + 1).trim();
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      return null;
    }
    return isValidSessionId(decoded) ? decoded : null;
  }

  return null;
}

/**
 * Attaches an HttpOnly, SameSite=Lax session cookie to a NextResponse.
 */
export function attachSessionCookie(
  response: NextResponse,
  sessionId: string,
): void {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: sessionId,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  });
}

/**
 * Formats a Set-Cookie header string for standard `Response` objects
 * (such as AI SDK streaming responses).
 */
export function buildSessionCookieHeader(sessionId: string): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    "Path=/",
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }
  return parts.join("; ");
}
