import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  createSession,
  getAdminSession,
  normalizeUserRole,
} from "@/lib/auth";
import { emailSchema, nameSchema } from "@/lib/password-policy";

const updateProfileSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  currentPassword: z.string().optional(),
});

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
      lastLoginAt: true,
      createdAt: true,
      _count: { select: { exams: true } },
    },
  });

  if (!user) {
    return NextResponse.json({ error: "Akun tidak ditemukan." }, { status: 404 });
  }

  return NextResponse.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: normalizeUserRole(user.role),
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      createdAt: user.createdAt.toISOString(),
      examCount: user._count.exams,
    },
  });
}

export async function PATCH(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || "Data profil tidak valid.";
      return NextResponse.json({ error: firstIssue }, { status: 400 });
    }

    const { name, email, currentPassword } = parsed.data;

    const currentUser = await prisma.user.findUnique({
      where: { id: session.userId },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        role: true,
        tokenVersion: true,
      },
    });

    if (!currentUser) {
      return NextResponse.json({ error: "Akun tidak ditemukan." }, { status: 404 });
    }

    const emailChanged = email !== currentUser.email.toLowerCase();
    if (emailChanged) {
      if (!currentPassword) {
        return NextResponse.json(
          { error: "Masukkan kata sandi saat ini untuk mengubah alamat email." },
          { status: 400 }
        );
      }

      const validPassword = await bcrypt.compare(
        currentPassword,
        currentUser.passwordHash
      );
      if (!validPassword) {
        return NextResponse.json(
          { error: "Kata sandi saat ini tidak sesuai." },
          { status: 401 }
        );
      }

      const existing = await prisma.user.findUnique({
        where: { email },
        select: { id: true },
      });
      if (existing && existing.id !== currentUser.id) {
        return NextResponse.json(
          { error: "Alamat email tersebut sudah digunakan oleh akun lain." },
          { status: 409 }
        );
      }
    }

    const updated = await prisma.user.update({
      where: { id: currentUser.id },
      data: { name, email },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        tokenVersion: true,
      },
    });

    const role = normalizeUserRole(updated.role);
    await createSession(
      {
        userId: updated.id,
        name: updated.name,
        email: updated.email,
        role,
        tokenVersion: updated.tokenVersion,
      },
      { rememberMe: false }
    );

    return NextResponse.json({
      ok: true,
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role,
      },
    });
  } catch (err) {
    console.error("[admin/account PATCH] Error:", err);
    return NextResponse.json(
      { error: "Gagal menyimpan perubahan profil." },
      { status: 500 }
    );
  }
}
