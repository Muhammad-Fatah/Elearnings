import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { createSession, normalizeUserRole } from "@/lib/auth";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  extractClientIp,
  formatRetryAfterIndonesian,
  recordLoginFailure,
} from "@/lib/login-rate-limit";

// Hash dummy valid untuk menyamakan waktu komputasi saat email tidak terdaftar
const DUMMY_PASSWORD_HASH =
  "$2b$10$CwTycUXWue0Thq9StjUM0uJ8uW7r6Q2w0P6mP5w0aH3p0d4H2k8eW";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const email = String(body?.email ?? "").trim().toLowerCase();
    const password = String(body?.password ?? "");
    const rememberMe = Boolean(body?.rememberMe);

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email dan kata sandi wajib diisi." },
        { status: 400 }
      );
    }

    if (email.length > 120 || password.length > 200) {
      return NextResponse.json(
        { error: "Input email atau kata sandi tidak valid." },
        { status: 400 }
      );
    }

    const clientIp = extractClientIp(request);
    const limitStatus = checkLoginRateLimit(clientIp, email);
    if (!limitStatus.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${formatRetryAfterIndonesian(limitStatus.retryAfterSeconds)}.`,
          retryAfterSeconds: limitStatus.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(limitStatus.retryAfterSeconds),
          },
        }
      );
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        tokenVersion: true,
        passwordHash: true,
      },
    });

    const passwordValid = await bcrypt.compare(
      password,
      user ? user.passwordHash : DUMMY_PASSWORD_HASH
    );

    if (!user || !passwordValid) {
      const nextLimit = recordLoginFailure(clientIp, email);
      if (!nextLimit.allowed) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${formatRetryAfterIndonesian(nextLimit.retryAfterSeconds)}.`,
            retryAfterSeconds: nextLimit.retryAfterSeconds,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(nextLimit.retryAfterSeconds),
            },
          }
        );
      }

      const hint =
        nextLimit.remainingAttempts <= 2 && nextLimit.remainingAttempts > 0
          ? ` (${nextLimit.remainingAttempts} percobaan tersisa sebelum jeda sementara)`
          : "";

      return NextResponse.json(
        { error: `Email atau kata sandi salah.${hint}` },
        { status: 401 }
      );
    }

    if (!user.isActive) {
      return NextResponse.json(
        {
          error:
            "Akun pengajar Anda sedang dinonaktifkan. Hubungi administrator untuk mengaktifkan kembali.",
        },
        { status: 403 }
      );
    }

    clearLoginFailures(clientIp, email);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const role = normalizeUserRole(user.role);

    await createSession(
      {
        userId: user.id,
        email: user.email,
        name: user.name,
        role,
        tokenVersion: user.tokenVersion,
      },
      { rememberMe }
    );

    return NextResponse.json({
      ok: true,
      user: {
        name: user.name,
        email: user.email,
        role,
      },
    });
  } catch (err) {
    console.error("[admin/login] Error:", err);
    return NextResponse.json(
      { error: "Terjadi kesalahan saat memproses login." },
      { status: 500 }
    );
  }
}
