import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buildLoginRedirectUrl, getAdminSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hydrateQuestionFromDb } from "@/lib/question-utils";
import ExamEditor from "@/components/admin/ExamEditor";
import type { ExamImportPayload } from "@/lib/exam-schema";

type PageProps = { params: Promise<{ id: string }> };

export default async function EditExamPage({ params }: PageProps) {
  const { id } = await params;
  const session = await getAdminSession();
  if (!session) redirect(buildLoginRedirectUrl(`/admin/exams/${id}/edit`));
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: { questions: { orderBy: { order: "asc" } } },
  });

  if (!exam) notFound();

  const initialDraft: ExamImportPayload = {
    meta: {
      title: exam.title,
      subject: exam.subject,
      level: exam.level,
      durationMinutes: exam.durationMinutes,
      passingGrade: exam.passingGrade,
      allowShuffle: exam.allowShuffle,
      showDiscussion: exam.showDiscussion,
      mode: exam.mode === "EXAM" ? "EXAM" : "PRACTICE",
    },
    questions: exam.questions.map(hydrateQuestionFromDb),
  };

  const initialStatus =
    exam.status === "PUBLISHED" || exam.status === "CLOSED"
      ? exam.status
      : "DRAFT";

  return (
    <main className="min-h-screen bg-slate-100 pb-16">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Kelola &amp; Sunting Paket Ujian</h1>
          <p className="text-xs text-slate-300">
            {exam.title} • Kode Ruang:{" "}
            <span className="font-mono font-bold text-white">{exam.code}</span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            href={`/admin/exams/${exam.id}/results`}
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-xs font-semibold"
          >
            Laporan Hasil
          </Link>
          <a
            href={`/api/admin/exams/${exam.id}/export-excel`}
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-xs font-semibold"
          >
            ↓ Ekspor Excel
          </a>
          <Link
            href="/admin"
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm"
          >
            ← Dashboard
          </Link>
        </div>
      </header>

      <div className="max-w-5xl mx-auto p-6">
        <ExamEditor
          examId={exam.id}
          initialCode={exam.code}
          initialStatus={initialStatus}
          initialDraft={initialDraft}
        />
      </div>
    </main>
  );
}
