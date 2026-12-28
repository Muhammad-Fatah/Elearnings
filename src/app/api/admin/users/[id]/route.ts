import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAdminSession, normalizeUserRole } from "@/lib/auth";
import {
  nameSchema,
  passwordPolicySchema,
  userRoleSchema,
} from "@/lib/password-policy";

type RouteContext = { params: Promise<{ id: string }> };

const updateUserSchema = z.object({
  name: nameSchema.optional(),
  role: userRoleSchema.optional(),
  isActive: z.boolean().optional(),
  newPassword: passwordPolicySchema.optional(),
});

export async function PATCH(request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json(
      { error: "Hanya administrator yang dapat mengubah akun pengajar." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = updateUserSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue =
        parsed.error.issues[0]?.message || "Data pembaruan akun tidak valid.";
      return NextResponse.json({ error: firstIssue }, { status: 400 });
    }

    const target = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
      },
    });

    if (!target) {
      return NextResponse.json(
        { error: "Akun pengajar tidak ditemukan." },
        { status: 404 }
      );
    }

    const { name, role, isActive, newPassword } = parsed.data;
    const isSelf = target.id === session.userId;

    if (isSelf && isActive === false) {
      return NextResponse.json(
        { error: "Anda tidak dapat menonaktifkan akun sendiri." },
        { status: 400 }
      );
    }

    if (isSelf && role && role !== "ADMIN") {
      return NextResponse.json(
        { error: "Anda tidak dapat menurunkan role akun sendiri." },
        { status: 400 }
      );
    }

    if (isSelf && newPassword) {
      return NextResponse.json(
        {
          error:
            "Untuk keamanan, ubah kata sandi akun Anda sendiri melalui halaman Pengaturan Akun.",
        },
        { status: 400 }
      );
    }

    const targetCurrentRole = normalizeUserRole(target.role);
    const removingAdminPrivilege =
      targetCurrentRole === "ADMIN" &&
      target.isActive &&
      ((role !== undefined && role !== "ADMIN") || isActive === false);

    if (removingAdminPrivilege) {
      const activeAdminCount = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      if (activeAdminCount <= 1) {
        return NextResponse.json(
          { error: "Harus ada minimal satu akun Administrator yang aktif." },
          { status: 400 }
        );
      }
    }

    const shouldRevokeSessions =
      (isActive !== undefined && isActive !== target.isActive && !isActive) ||
      (role !== undefined && role !== targetCurrentRole) ||
      Boolean(newPassword);

    const updateData: {
      name?: string;
      role?: string;
      isActive?: boolean;
      passwordHash?: string;
      tokenVersion?: { increment: number };
    } = {};

    if (name !== undefined) updateData.name = name;
    if (role !== undefined) updateData.role = role;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (newPassword) {
      updateData.passwordHash = await bcrypt.hash(newPassword, 10);
    }
    if (shouldRevokeSessions) {
      updateData.tokenVersion = { increment: 1 };
    }

    const updated = await prisma.user.update({
      where: { id: target.id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        _count: {
          select: {
            exams: true,
            importJobs: true,
          },
        },
      },
    });

    return NextResponse.json({
      ok: true,
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: normalizeUserRole(updated.role),
        isActive: updated.isActive,
        lastLoginAt: updated.lastLoginAt?.toISOString() ?? null,
        createdAt: updated.createdAt.toISOString(),
        examCount: updated._count.exams,
        importJobCount: updated._count.importJobs,
      },
    });
  } catch (err) {
    console.error("[admin/users/[id] PATCH] Error:", err);
    return NextResponse.json(
      { error: "Gagal memperbarui akun pengajar." },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json(
      { error: "Hanya administrator yang dapat menghapus akun pengajar." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    if (id === session.userId) {
      return NextResponse.json(
        { error: "Anda tidak dapat menghapus akun sendiri." },
        { status: 400 }
      );
    }

    const target = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        isActive: true,
        _count: { select: { exams: true } },
      },
    });

    if (!target) {
      return NextResponse.json(
        { error: "Akun pengajar tidak ditemukan." },
        { status: 404 }
      );
    }

    if (normalizeUserRole(target.role) === "ADMIN" && target.isActive) {
      const activeAdminCount = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      if (activeAdminCount <= 1) {
        return NextResponse.json(
          { error: "Tidak dapat menghapus satu-satunya Administrator aktif." },
          { status: 400 }
        );
      }
    }

    if (target._count.exams > 0) {
      return NextResponse.json(
        {
          error: `Akun ini masih memiliki ${target._count.exams} paket ujian. Nonaktifkan akun saja agar data ujian dan nilai peserta tetap tersimpan.`,
        },
        { status: 400 }
      );
    }

    await prisma.user.delete({ where: { id: target.id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/users/[id] DELETE] Error:", err);
    return NextResponse.json(
      { error: "Gagal menghapus akun pengajar." },
      { status: 500 }
    );
  }
}
