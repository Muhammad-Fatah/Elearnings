import Link from "next/link";
import { redirect } from "next/navigation";
import { clearSession, getAdminSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import AdminDashboardClient from "@/components/admin/AdminDashboardClient";

type PageProps = {
  searchParams: Promise<{ published?: string }>;
};

export default async function AdminDashboardPage({ searchParams }: PageProps) {
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");

  const resolvedSearch = await searchParams;

  const exams = await prisma.exam.findMany({
    where: { authorId: session.userId },
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { questions: true, attempts: true } },
    },
  });

  async function handleLogout() {
    "use server";
    await clearSession();
    redirect("/admin/login");
  }

  return (
    <main className="min-h-screen bg-slate-100 pb-12">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Dashboard Admin CBT</h1>
          <p className="text-xs text-slate-300">
            Login sebagai {session.name} ({session.email})
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/admin/import"
            className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold"
          >
            + Buat Paket Soal
          </Link>
          <form action={handleLogout}>
            <button
              type="submit"
              className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm cursor-pointer"
            >
              Keluar
            </button>
          </form>
        </div>
      </header>

      <section className="max-w-5xl mx-auto p-6">
        <AdminDashboardClient
          justPublishedCode={resolvedSearch.published ?? ""}
          initialExams={exams.map((e) => ({
            id: e.id,
            code: e.code,
            title: e.title,
            subject: e.subject,
            level: e.level,
            durationMinutes: e.durationMinutes,
            mode: e.mode,
            status: e.status,
            questionCount: e._count.questions,
            attemptCount: e._count.attempts,
            createdAt: e.createdAt.toISOString(),
          }))}
        />
      </section>
    </main>
  );
}
