import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  createSession,
  getAdminSession,
  normalizeUserRole,
} from "@/lib/auth";
import { passwordPolicySchema } from "@/lib/password-policy";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Kata sandi saat ini wajib diisi."),
  newPassword: passwordPolicySchema,
});

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue =
        parsed.error.issues[0]?.message || "Format kata sandi tidak valid.";
      return NextResponse.json({ error: firstIssue }, { status: 400 });
    }

    const { currentPassword, newPassword } = parsed.data;
    if (currentPassword === newPassword) {
      return NextResponse.json(
        { error: "Kata sandi baru tidak boleh sama dengan kata sandi lama." },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        passwordHash: true,
      },
    });

    if (!user) {
      return NextResponse.json({ error: "Akun tidak ditemukan." }, { status: 404 });
    }

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      return NextResponse.json(
        { error: "Kata sandi saat ini tidak sesuai." },
        { status: 401 }
      );
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: newHash,
        tokenVersion: { increment: 1 },
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        tokenVersion: true,
      },
    });

    // Terbitkan ulang sesi untuk browser ini; semua perangkat lain otomatis keluar
    await createSession(
      {
        userId: updated.id,
        email: updated.email,
        name: updated.name,
        role: normalizeUserRole(updated.role),
        tokenVersion: updated.tokenVersion,
      },
      { rememberMe: false }
    );

    return NextResponse.json({
      ok: true,
      message:
        "Kata sandi berhasil diperbarui. Semua sesi di perangkat lain telah dicabut.",
    });
  } catch (err) {
    console.error("[admin/account/password POST] Error:", err);
    return NextResponse.json(
      { error: "Gagal memperbarui kata sandi." },
      { status: 500 }
    );
  }
}
