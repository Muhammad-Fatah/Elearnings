import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buildLoginRedirectUrl, getAdminSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  evaluateQuestionAnswer,
  hydrateQuestionWithId,
  type AnswerMap,
} from "@/lib/grading";
import ExamResultsClient from "@/components/admin/ExamResultsClient";

type PageProps = { params: Promise<{ id: string }> };

const TYPE_SHORT: Record<string, string> = {
  SINGLE_CHOICE: "PG",
  MULTIPLE_CHOICE: "PG Kompleks",
  TRUE_FALSE: "Benar/Salah",
};

export default async function ExamResultsPage({ params }: PageProps) {
  const { id } = await params;
  const session = await getAdminSession();
  if (!session) redirect(buildLoginRedirectUrl(`/admin/exams/${id}/results`));
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: {
      questions: { orderBy: { order: "asc" } },
      attempts: { orderBy: { startedAt: "desc" } },
    },
  });

  if (!exam) notFound();

  const questions = exam.questions.map(hydrateQuestionWithId);
  const submitted = exam.attempts.filter((a) => a.submittedAt !== null);
  const inProgress = exam.attempts.filter((a) => a.submittedAt === null);
  const inProgressCount = inProgress.length;

  const scores = submitted.map((a) => a.score ?? 0);
  const avgScore =
    scores.length > 0
      ? Math.round(scores.reduce((acc, s) => acc + s, 0) / scores.length)
      : 0;
  const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
  const minScore = scores.length > 0 ? Math.min(...scores) : 0;
  const passedCount = scores.filter((s) => s >= exam.passingGrade).length;
  const passRate =
    scores.length > 0 ? Math.round((passedCount / scores.length) * 100) : 0;

  // Analisis butir soal & topik tersulit
  const itemStats = questions.map((q) => ({
    question: q,
    correct: 0,
    total: submitted.length,
  }));

  const topicMap = new Map<string, { correct: number; total: number }>();

  for (const attempt of submitted) {
    let ansMap: AnswerMap = {};
    try {
      const parsed = JSON.parse(attempt.answersJson);
      if (parsed && typeof parsed === "object") ansMap = parsed as AnswerMap;
    } catch {
      ansMap = {};
    }

    itemStats.forEach((entry) => {
      const { isCorrect } = evaluateQuestionAnswer(
        entry.question,
        ansMap[entry.question.id]
      );
      if (isCorrect) entry.correct += 1;

      const t = entry.question.topic || "Umum";
      const tStat = topicMap.get(t) ?? { correct: 0, total: 0 };
      tStat.total += 1;
      if (isCorrect) tStat.correct += 1;
      topicMap.set(t, tStat);
    });
  }

  const hardestTopics = Array.from(topicMap.entries())
    .map(([topic, st]) => ({
      topic,
      correctRate: st.total > 0 ? Math.round((st.correct / st.total) * 100) : 0,
      wrongRate:
        st.total > 0
          ? Math.round(((st.total - st.correct) / st.total) * 100)
          : 0,
    }))
    .sort((a, b) => a.correctRate - b.correctRate)
    .slice(0, 3);

  return (
    <main className="min-h-screen bg-slate-100 pb-16">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">
            Laporan Hasil &amp; Analisis Evaluasi
          </h1>
          <p className="text-xs text-slate-300">
            {exam.title} • Kode Ruang:{" "}
            <span className="font-mono font-bold text-white">{exam.code}</span>{" "}
            • KKM {exam.passingGrade}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <a
            href={`/api/admin/exams/${exam.id}/results-csv`}
            className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white"
          >
            ↓ Ekspor Rekap CSV
          </a>
          <Link
            href={`/admin/exams/${exam.id}/edit`}
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-xs font-semibold"
          >
            Sunting Soal
          </Link>
          <Link
            href="/admin"
            className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm"
          >
            ← Dashboard
          </Link>
        </div>
      </header>

      <div className="max-w-6xl mx-auto p-6 space-y-6">
        {/* RINGKASAN METRIK */}
        <section className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Peserta Selesai</p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1">
              {submitted.length}
            </p>
            {inProgressCount > 0 && (
              <p className="text-[11px] text-amber-700 mt-0.5">
                +{inProgressCount} sedang mengerjakan
              </p>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Rata-rata Nilai</p>
            <p className="text-2xl font-extrabold text-blue-700 mt-1">
              {avgScore}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Tertinggi {maxScore} • Terendah {minScore}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Lulus KKM ({exam.passingGrade})</p>
            <p className="text-2xl font-extrabold text-green-700 mt-1">
              {passRate}%
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {passedCount} dari {submitted.length} peserta
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Topik Paling Sulit</p>
            {hardestTopics.length > 0 && submitted.length > 0 ? (
              <div className="mt-1 space-y-0.5">
                {hardestTopics.map((t) => (
                  <p
                    key={t.topic}
                    className="text-xs text-slate-800 truncate"
                    title={`${t.topic} (${t.wrongRate}% salah)`}
                  >
                    <span className="font-bold text-red-600">
                      {t.wrongRate}% salah
                    </span>{" "}
                    — {t.topic}
                  </p>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 mt-2">Belum ada data</p>
            )}
          </div>
        </section>

        {/* DAFTAR NILAI PESERTA INTERAKTIF (DETAIL, HITUNG ULANG, RESET SESI) */}
        <ExamResultsClient
          examId={exam.id}
          examCode={exam.code}
          passingGrade={exam.passingGrade}
          totalQuestions={questions.length}
          initialSubmitted={submitted.map((a) => ({
            id: a.id,
            studentName: a.studentName,
            participantNo: a.participantNo,
            score: a.score ?? 0,
            correctCount: a.correctCount ?? 0,
            tabSwitchCount: a.tabSwitchCount,
            startedAt: a.startedAt.toISOString(),
            submittedAt: a.submittedAt?.toISOString() ?? null,
          }))}
          initialInProgress={inProgress.map((a) => ({
            id: a.id,
            studentName: a.studentName,
            participantNo: a.participantNo,
            score: 0,
            correctCount: 0,
            tabSwitchCount: a.tabSwitchCount,
            startedAt: a.startedAt.toISOString(),
            submittedAt: null,
          }))}
        />

        {/* ANALISIS BUTIR SOAL */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="font-bold text-slate-900">
              Analisis Butir Soal ({questions.length} Soal)
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left w-16">No</th>
                  <th className="px-4 py-3 text-left w-28">Tipe</th>
                  <th className="px-4 py-3 text-left w-40">Topik</th>
                  <th className="px-4 py-3 text-left">Cuplikan Soal</th>
                  <th className="px-4 py-3 text-right w-44">Tingkat Benar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {itemStats.map(({ question, correct, total }) => {
                  const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
                  return (
                    <tr key={question.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-bold text-slate-700">
                        #{question.order}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-slate-600">
                        {TYPE_SHORT[question.questionType] ?? "PG"}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        {question.topic}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 max-w-md truncate">
                        {question.text}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {total === 0 ? (
                          <span className="text-xs text-slate-400">—</span>
                        ) : (
                          <div className="flex items-center justify-end gap-2">
                            <div className="w-20 h-2 bg-slate-200 rounded-full overflow-hidden">
                              <div
                                className={`h-full ${
                                  pct >= 70
                                    ? "bg-green-600"
                                    : pct >= 40
                                      ? "bg-amber-500"
                                      : "bg-red-500"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-xs font-bold text-slate-800 w-10">
                              {pct}%
                            </span>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
