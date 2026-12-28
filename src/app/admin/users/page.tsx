import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import {
  buildLoginRedirectUrl,
  getAdminSession,
  normalizeUserRole,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import UserManagementClient from "@/components/admin/UserManagementClient";

export const metadata: Metadata = {
  title: "Kelola Akun Pengajar",
};

export default async function AdminUsersPage() {
  const session = await getAdminSession();
  if (!session) redirect(buildLoginRedirectUrl("/admin/users"));
  if (session.role !== "ADMIN") redirect("/admin");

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

  return (
    <main className="min-h-screen bg-slate-100 pb-12">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Kelola Akun Pengajar</h1>
          <p className="text-xs text-slate-300">
            Tambah akun guru baru, reset kata sandi, atau atur hak akses panel
            pengajar.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <Link
            href="/admin/account"
            className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200"
          >
            Pengaturan Akun
          </Link>
          <Link
            href="/admin"
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm"
          >
            ← Dashboard
          </Link>
        </div>
      </header>

      <section className="max-w-5xl mx-auto p-6">
        <UserManagementClient
          currentUserId={session.userId}
          initialUsers={users.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            role: normalizeUserRole(u.role),
            isActive: u.isActive,
            lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
            createdAt: u.createdAt.toISOString(),
            examCount: u._count.exams,
            importJobCount: u._count.importJobs,
          }))}
        />
      </section>
    </main>
  );
}
