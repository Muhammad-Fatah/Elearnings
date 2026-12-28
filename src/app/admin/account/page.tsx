import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import {
  buildLoginRedirectUrl,
  getAdminSession,
  normalizeUserRole,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import AccountSettingsClient from "@/components/admin/AccountSettingsClient";

export const metadata: Metadata = {
  title: "Pengaturan Akun",
};

export default async function AdminAccountPage() {
  const session = await getAdminSession();
  if (!session) redirect(buildLoginRedirectUrl("/admin/account"));

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      lastLoginAt: true,
      createdAt: true,
      _count: { select: { exams: true } },
    },
  });

  if (!user) redirect("/admin/login");

  return (
    <main className="min-h-screen bg-slate-100 pb-12">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Pengaturan Akun &amp; Keamanan</h1>
          <p className="text-xs text-slate-300">
            Kelola profil, kata sandi, dan sesi login akun Anda.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {session.role === "ADMIN" && (
            <Link
              href="/admin/users"
              className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200"
            >
              Kelola Pengajar
            </Link>
          )}
          <Link
            href="/admin"
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm"
          >
            ← Dashboard
          </Link>
        </div>
      </header>

      <section className="max-w-5xl mx-auto p-6">
        <AccountSettingsClient
          initialProfile={{
            id: user.id,
            name: user.name,
            email: user.email,
            role: normalizeUserRole(user.role),
            lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
            createdAt: user.createdAt.toISOString(),
            examCount: user._count.exams,
          }}
        />
      </section>
    </main>
  );
}
