import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import ExamRunnerClient from "@/components/exam/ExamRunnerClient";

type PageProps = { params: Promise<{ code: string }> };

export default async function StudentExamPage({ params }: PageProps) {
  const { code } = await params;
  const normalizedCode = code.trim().toUpperCase();

  const exam = await prisma.exam.findUnique({
    where: { code: normalizedCode },
    select: {
      id: true,
      code: true,
      title: true,
      subject: true,
      level: true,
      durationMinutes: true,
      passingGrade: true,
      allowShuffle: true,
      showDiscussion: true,
      mode: true,
      status: true,
      _count: { select: { questions: true } },
    },
  });

  if (!exam) notFound();

  if (exam.status !== "PUBLISHED") {
    return (
      <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs max-w-md w-full p-7 text-center space-y-4">
          <span className="inline-block rounded-full bg-slate-100 text-slate-700 px-3 py-1 text-xs font-semibold">
            {exam.status === "DRAFT" ? "Belum Dibuka" : "Sesi Ditutup"}
          </span>
          <h1 className="text-lg font-bold text-slate-900">{exam.title}</h1>
          <p className="text-sm text-slate-600">
            {exam.status === "DRAFT"
              ? "Paket ujian ini masih dalam tahap penyusunan dan belum dibuka untuk peserta."
              : "Sesi ujian untuk kode ruang ini telah ditutup oleh pengajar."}
          </p>
          <Link
            href="/"
            className="inline-block rounded-xl bg-blue-700 hover:bg-blue-800 text-white px-5 py-2.5 text-xs font-semibold transition"
          >
            ← Kembali ke Beranda
          </Link>
        </div>
      </main>
    );
  }

  return (
    <ExamRunnerClient
      exam={{
        id: exam.id,
        code: exam.code,
        title: exam.title,
        subject: exam.subject,
        level: exam.level,
        durationMinutes: exam.durationMinutes,
        passingGrade: exam.passingGrade,
        allowShuffle: exam.allowShuffle,
        showDiscussion: exam.showDiscussion,
        mode: exam.mode,
        questionCount: exam._count.questions,
      }}
    />
  );
}
