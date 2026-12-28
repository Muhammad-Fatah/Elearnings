import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAdminSession, normalizeUserRole } from "@/lib/auth";
import {
  emailSchema,
  nameSchema,
  passwordPolicySchema,
  userRoleSchema,
} from "@/lib/password-policy";

const createUserSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordPolicySchema,
  role: userRoleSchema.default("TEACHER"),
});

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json(
      { error: "Hanya administrator yang dapat mengakses manajemen pengajar." },
      { status: 403 }
    );
  }

  const users = await prisma.user.findMany({
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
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
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: normalizeUserRole(u.role),
      isActive: u.isActive,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
      examCount: u._count.exams,
      importJobCount: u._count.importJobs,
    })),
  });
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json(
      { error: "Hanya administrator yang dapat menambah akun pengajar." },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    const parsed = createUserSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue =
        parsed.error.issues[0]?.message || "Data akun pengajar tidak valid.";
      return NextResponse.json({ error: firstIssue }, { status: 400 });
    }

    const { name, email, password, role } = parsed.data;

    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      return NextResponse.json(
        { error: "Alamat email sudah terdaftar." },
        { status: 409 }
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        user: {
          id: created.id,
          name: created.name,
          email: created.email,
          role: normalizeUserRole(created.role),
          isActive: created.isActive,
          lastLoginAt: created.lastLoginAt?.toISOString() ?? null,
          createdAt: created.createdAt.toISOString(),
          examCount: 0,
          importJobCount: 0,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[admin/users POST] Error:", err);
    return NextResponse.json(
      { error: "Gagal menambahkan akun pengajar." },
      { status: 500 }
    );
  }
}
