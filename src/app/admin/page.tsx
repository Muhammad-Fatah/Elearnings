import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildLoginRedirectUrl,
  clearSession,
  getAdminSession,
} from "@/lib/auth";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { kickImportWorker } from "@/lib/import-worker";
import AdminDashboardClient from "@/components/admin/AdminDashboardClient";

type PageProps = {
  searchParams: Promise<{ published?: string }>;
};

export default async function AdminDashboardPage({ searchParams }: PageProps) {
  const session = await getAdminSession();
  if (!session) redirect(buildLoginRedirectUrl("/admin"));

  await ensureSqliteWal();
  const resolvedSearch = await searchParams;

  const [exams, activeImportJobs] = await Promise.all([
    prisma.exam.findMany({
      where: { authorId: session.userId },
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { questions: true, attempts: true } },
      },
    }),
    prisma.importJob.findMany({
      where: {
        authorId: session.userId,
        mode: "CREATE_DRAFT",
        status: {
          in: ["PENDING", "EXTRACTING_KEY", "PROCESSING", "PARTIAL_FAILED"],
        },
      },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: {
        id: true,
        status: true,
        totalPages: true,
        totalChunks: true,
        completedChunks: true,
        failedChunks: true,
        extractedCount: true,
        progressMessage: true,
      },
    }),
  ]);

  if (
    activeImportJobs.some((j) =>
      ["PENDING", "EXTRACTING_KEY", "PROCESSING"].includes(j.status)
    )
  ) {
    kickImportWorker();
  }

  async function handleLogout() {
    "use server";
    await clearSession();
    redirect("/admin/login");
  }

  return (
    <main className="min-h-screen bg-slate-100 pb-12">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Dashboard Pengajar — Elearnings</h1>
          <p className="text-xs text-slate-300 flex items-center gap-2 flex-wrap">
            <span>
              Masuk sebagai {session.name} ({session.email})
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                session.role === "ADMIN"
                  ? "bg-purple-500/20 text-purple-200 border border-purple-400/30"
                  : "bg-blue-500/20 text-blue-200 border border-blue-400/30"
              }`}
            >
              {session.role === "ADMIN" ? "Admin" : "Pengajar"}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            href="/"
            className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200"
          >
            Beranda Peserta
          </Link>
          {session.role === "ADMIN" && (
            <Link
              href="/admin/users"
              className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200"
            >
              Kelola Pengajar
            </Link>
          )}
          <Link
            href="/admin/account"
            className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200"
          >
            Akun
          </Link>
          <Link
            href="/admin/import"
            className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold"
          >
            + Buat Paket Ujian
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

      <section className="max-w-5xl mx-auto p-6 space-y-4">
        {activeImportJobs.length > 0 && (
          <div className="space-y-2">
            {activeImportJobs.map((job) => (
              <div
                key={job.id}
                className={`rounded-xl border px-4 py-3 flex items-center justify-between flex-wrap gap-3 ${
                  job.status === "PARTIAL_FAILED"
                    ? "bg-amber-50 border-amber-300 text-amber-950"
                    : "bg-blue-50 border-blue-200 text-blue-950"
                }`}
              >
                <div className="text-xs space-y-0.5">
                  <p className="font-bold">
                    {job.status === "PARTIAL_FAILED"
                      ? `Impor Soal Sebagian Gagal (${job.completedChunks}/${job.totalChunks} bagian)`
                      : `Impor Soal Sedang Berjalan di Server (${job.completedChunks}/${job.totalChunks} bagian)`}
                  </p>
                  <p className="opacity-85">
                    {job.totalPages > 0 ? `${job.totalPages} halaman • ` : ""}
                    {job.extractedCount} soal terbaca — {job.progressMessage}
                  </p>
                </div>
                <Link
                  href={`/admin/import?job=${encodeURIComponent(job.id)}`}
                  className="rounded-lg bg-slate-900 hover:bg-slate-800 text-white px-3.5 py-1.5 text-xs font-semibold shrink-0"
                >
                  Lihat Progres →
                </Link>
              </div>
            ))}
          </div>
        )}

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
