import { cache } from "react";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = "cbt_admin_session";
const SHORT_SESSION_SECONDS = 60 * 60 * 12; // 12 jam
const REMEMBER_SESSION_SECONDS = 60 * 60 * 24 * 7; // 7 hari

export type UserRole = "ADMIN" | "TEACHER";

export interface AdminSession {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  tokenVersion: number;
}

export interface CreateSessionOptions {
  rememberMe?: boolean;
}

let warnedShortSecret = false;

function getSecretKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "JWT_SECRET wajib diatur di environment variable saat mode production."
      );
    }
    return new TextEncoder().encode("dev-secret-ganti-minimal-32-karakter");
  }

  if (
    process.env.NODE_ENV === "production" &&
    secret.length < 32 &&
    !warnedShortSecret
  ) {
    warnedShortSecret = true;
    console.warn(
      "[auth] Peringatan keamanan: JWT_SECRET sebaiknya minimal 32 karakter acak di mode production."
    );
  }

  return new TextEncoder().encode(secret);
}

function shouldUseSecureCookie() {
  if (process.env.COOKIE_SECURE === "false") return false;
  if (process.env.COOKIE_SECURE === "true") return true;
  return process.env.NODE_ENV === "production";
}

export function normalizeUserRole(role: string | null | undefined): UserRole {
  return role === "ADMIN" ? "ADMIN" : "TEACHER";
}

export function sanitizeNextPath(
  next: string | null | undefined,
  fallback = "/admin"
): string {
  if (!next || typeof next !== "string") return fallback;
  const trimmed = next.trim();
  if (!trimmed.startsWith("/admin")) return fallback;
  if (trimmed.startsWith("//") || trimmed.includes("\\")) return fallback;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return fallback;
  if (trimmed === "/admin/login" || trimmed.startsWith("/admin/login?")) {
    return fallback;
  }
  return trimmed;
}

export function buildLoginRedirectUrl(nextPath?: string, reason?: string): string {
  const params = new URLSearchParams();
  if (nextPath) {
    const safeNext = sanitizeNextPath(nextPath, "");
    if (safeNext && safeNext !== "/admin") {
      params.set("next", safeNext);
    }
  }
  if (reason) {
    params.set("reason", reason);
  }
  const query = params.toString();
  return query ? `/admin/login?${query}` : "/admin/login";
}

export async function createSession(
  session: AdminSession,
  options: CreateSessionOptions = {}
) {
  const rememberMe = Boolean(options.rememberMe);
  const maxAge = rememberMe ? REMEMBER_SESSION_SECONDS : SHORT_SESSION_SECONDS;

  const token = await new SignJWT({
    userId: session.userId,
    email: session.email,
    name: session.name,
    role: session.role,
    tokenVersion: session.tokenVersion,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${maxAge}s`)
    .sign(getSecretKey());

  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/",
    maxAge,
  });
}

const loadVerifiedSession = cache(async (): Promise<AdminSession | null> => {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (typeof payload.userId !== "string" || !payload.userId) {
      return null;
    }

    const tokenVersion =
      typeof payload.tokenVersion === "number" ? payload.tokenVersion : 0;

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        tokenVersion: true,
      },
    });

    if (!user || !user.isActive || user.tokenVersion !== tokenVersion) {
      return null;
    }

    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: normalizeUserRole(user.role),
      tokenVersion: user.tokenVersion,
    };
  } catch {
    return null;
  }
});

export async function getAdminSession(): Promise<AdminSession | null> {
  return loadVerifiedSession();
}

export async function requireAdminRole(): Promise<AdminSession | null> {
  const session = await getAdminSession();
  if (!session || session.role !== "ADMIN") return null;
  return session;
}

export async function clearSession() {
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/",
    maxAge: 0,
  });
}
