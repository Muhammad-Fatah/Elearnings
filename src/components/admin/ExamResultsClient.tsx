"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { GradedQuestionResult } from "@/lib/grading";
import { OPTION_LETTERS } from "@/lib/question-utils";
import QuestionContent from "@/components/QuestionContent";

export interface ResultAttemptRow {
  id: string;
  studentName: string;
  participantNo: string;
  score: number;
  correctCount: number;
  tabSwitchCount: number;
  startedAt: string;
  submittedAt: string | null;
}

interface AttemptDetailPayload {
  attemptId: string;
  studentName: string;
  participantNo: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  passingGrade: number;
  passed: boolean;
  tabSwitchCount: number;
  startedAt: string;
  submittedAt: string | null;
  results: GradedQuestionResult[];
}

interface Props {
  examId: string;
  examCode: string;
  passingGrade: number;
  totalQuestions: number;
  initialSubmitted: ResultAttemptRow[];
  initialInProgress: ResultAttemptRow[];
}

function formatDuration(startIso: string, endIso: string | null): string {
  if (!endIso) return "Berlangsung";
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return "< 1 mnt";
  const mins = Math.max(1, Math.round((e - s) / 60000));
  return `${mins} mnt`;
}

export default function ExamResultsClient({
  examId,
  examCode,
  passingGrade,
  totalQuestions,
  initialSubmitted,
  initialInProgress,
}: Props) {
  const router = useRouter();
  const [submitted, setSubmitted] =
    useState<ResultAttemptRow[]>(initialSubmitted);
  const [inProgress, setInProgress] =
    useState<ResultAttemptRow[]>(initialInProgress);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "passed" | "failed"
  >("all");
  const [sortBy, setSortBy] = useState<
    "latest" | "score_desc" | "score_asc" | "name_asc" | "tabs_desc"
  >("latest");

  const [regrading, setRegrading] = useState(false);
  const [bannerMsg, setBannerMsg] = useState("");
  const [bannerErr, setBannerErr] = useState("");

  // Modal detail jawaban siswa
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<AttemptDetailPayload | null>(
    null
  );

  // Modal konfirmasi reset sesi siswa
  const [deleteTarget, setDeleteTarget] = useState<ResultAttemptRow | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const filteredSubmitted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = submitted.filter((a) => {
      const matchesQ =
        !q ||
        a.studentName.toLowerCase().includes(q) ||
        a.participantNo.toLowerCase().includes(q);
      if (!matchesQ) return false;
      const passed = a.score >= passingGrade;
      if (statusFilter === "passed") return passed;
      if (statusFilter === "failed") return !passed;
      return true;
    });

    const copy = [...list];
    copy.sort((a, b) => {
      if (sortBy === "score_desc") return b.score - a.score;
      if (sortBy === "score_asc") return a.score - b.score;
      if (sortBy === "name_asc")
        return a.studentName.localeCompare(b.studentName, "id");
      if (sortBy === "tabs_desc") return b.tabSwitchCount - a.tabSwitchCount;
      const ta = a.submittedAt ? new Date(a.submittedAt).getTime() : 0;
      const tb = b.submittedAt ? new Date(b.submittedAt).getTime() : 0;
      return tb - ta;
    });
    return copy;
  }, [submitted, query, statusFilter, sortBy, passingGrade]);

  async function handleRegradeAll() {
    setRegrading(true);
    setBannerMsg("");
    setBannerErr("");
    try {
      const res = await fetch(`/api/admin/exams/${examId}/regrade`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBannerErr(data.error || "Gagal menghitung ulang nilai peserta.");
        return;
      }
      setBannerMsg(
        `Berhasil menghitung ulang ${data.totalAttempts ?? 0} lembar jawaban (${data.updatedCount ?? 0} nilai berubah mengikuti kunci terbaru).`
      );
      router.refresh();
    } catch {
      setBannerErr("Gagal terhubung ke server.");
    } finally {
      setRegrading(false);
    }
  }

  async function handleOpenDetail(attemptId: string) {
    setDetailLoading(true);
    setDetailData(null);
    setBannerErr("");
    try {
      const res = await fetch(
        `/api/admin/exams/${examId}/attempts/${encodeURIComponent(attemptId)}`,
        { cache: "no-store" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBannerErr(data.error || "Gagal memuat detail jawaban peserta.");
        return;
      }
      setDetailData(data as AttemptDetailPayload);
    } catch {
      setBannerErr("Gagal terhubung ke server.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setBannerErr("");
    setBannerMsg("");
    try {
      const res = await fetch(
        `/api/admin/exams/${examId}/attempts/${encodeURIComponent(deleteTarget.id)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBannerErr(data.error || "Gagal mereset sesi peserta.");
        return;
      }
      setSubmitted((prev) => prev.filter((a) => a.id !== deleteTarget.id));
      setInProgress((prev) => prev.filter((a) => a.id !== deleteTarget.id));
      setBannerMsg(
        `Sesi atas nama ${deleteTarget.studentName} (${deleteTarget.participantNo}) berhasil dihapus/direset.`
      );
      setDeleteTarget(null);
      router.refresh();
    } catch {
      setBannerErr("Gagal terhubung ke server.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      {bannerMsg && (
        <div className="rounded-xl bg-green-50 border border-green-200 px-4 py-3 text-xs font-medium text-green-800">
          {bannerMsg}
        </div>
      )}
      {bannerErr && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700">
          {bannerErr}
        </div>
      )}

      {/* DAFTAR PESERTA SEDANG MENGERJAKAN */}
      {inProgress.length > 0 && (
        <section className="bg-amber-50 border border-amber-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-amber-200 flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="font-bold text-amber-950 text-sm">
                Peserta Sedang Mengerjakan ({inProgress.length})
              </h2>
              <p className="text-xs text-amber-800">
                Gunakan tombol Reset Sesi jika peserta mengalami kendala
                perangkat dan perlu memulai ulang di Mode Ujian.
              </p>
            </div>
          </div>
          <div className="divide-y divide-amber-200/70">
            {inProgress.map((a) => (
              <div
                key={a.id}
                className="px-5 py-3 flex items-center justify-between flex-wrap gap-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-900">
                    {a.studentName}
                  </span>{" "}
                  <span className="font-mono text-slate-600">
                    ({a.participantNo})
                  </span>
                  <span className="text-slate-500 ml-2">
                    Mulai:{" "}
                    {new Date(a.startedAt).toLocaleString("id-ID", {
                      timeZone: "Asia/Jakarta",
                    })}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(a)}
                  className="rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 px-2.5 py-1 font-semibold cursor-pointer"
                >
                  Reset Sesi
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* TABEL REKAP NILAI PESERTA */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="font-bold text-slate-900">
              Daftar Nilai Peserta ({filteredSubmitted.length}
              {filteredSubmitted.length !== submitted.length
                ? ` dari ${submitted.length}`
                : ""}
              )
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Klik <strong>Detail</strong> untuk meninjau lembar jawaban per
              butir soal, atau <strong>Hitung Ulang Nilai</strong> setelah
              memperbarui kunci jawaban.
            </p>
          </div>

          {submitted.length > 0 && (
            <button
              type="button"
              disabled={regrading}
              onClick={handleRegradeAll}
              className="rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-blue-800 px-3.5 py-2 text-xs font-semibold cursor-pointer"
            >
              {regrading ? "Menghitung Ulang..." : "↻ Hitung Ulang Semua Nilai"}
            </button>
          )}
        </div>

        {submitted.length > 0 && (
          <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2.5">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari nama atau nomor peserta..."
              className="flex-1 min-w-48 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
              {(
                [
                  ["all", "Semua"],
                  ["passed", "Lulus"],
                  ["failed", "Belum Lulus"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`px-3 py-1.5 font-semibold cursor-pointer ${
                    statusFilter === key
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="latest">Urutkan: Terbaru</option>
              <option value="score_desc">Nilai Tertinggi</option>
              <option value="score_asc">Nilai Terendah</option>
              <option value="name_asc">Nama A–Z</option>
              <option value="tabs_desc">Pindah Tab Terbanyak</option>
            </select>
          </div>
        )}

        {submitted.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            Belum ada peserta yang menyelesaikan ujian ini. Bagikan tautan{" "}
            <span className="font-mono font-semibold text-slate-800">
              /ujian/{examCode}
            </span>{" "}
            kepada peserta.
          </p>
        ) : filteredSubmitted.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            Tidak ada peserta yang sesuai dengan pencarian atau filter aktif.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left">No</th>
                  <th className="px-4 py-3 text-left">Nama Peserta</th>
                  <th className="px-4 py-3 text-left">No. Peserta / Kelas</th>
                  <th className="px-4 py-3 text-center">Nilai</th>
                  <th className="px-4 py-3 text-center">Benar</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-center">Durasi</th>
                  <th className="px-4 py-3 text-center">Pindah Tab</th>
                  <th className="px-4 py-3 text-left">Waktu Selesai</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredSubmitted.map((a, idx) => {
                  const passed = a.score >= passingGrade;
                  return (
                    <tr key={a.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-500">{idx + 1}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {a.studentName}
                      </td>
                      <td className="px-4 py-3 text-slate-700 font-mono text-xs">
                        {a.participantNo}
                      </td>
                      <td className="px-4 py-3 text-center font-extrabold text-slate-900">
                        {a.score}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-700">
                        {a.correctCount}/{totalQuestions}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            passed
                              ? "bg-green-100 text-green-800"
                              : "bg-red-100 text-red-700"
                          }`}
                        >
                          {passed ? "Lulus" : "Belum"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center text-xs text-slate-600">
                        {formatDuration(a.startedAt, a.submittedAt)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                            a.tabSwitchCount === 0
                              ? "bg-slate-100 text-slate-600"
                              : a.tabSwitchCount <= 2
                                ? "bg-amber-100 text-amber-800"
                                : "bg-red-100 text-red-700"
                          }`}
                        >
                          {a.tabSwitchCount}x
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {a.submittedAt
                          ? new Date(a.submittedAt).toLocaleString("id-ID", {
                              timeZone: "Asia/Jakarta",
                            })
                          : "—"}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(a.id)}
                          className="rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 px-2.5 py-1 text-xs font-semibold cursor-pointer"
                        >
                          Detail
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(a)}
                          className="rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-2.5 py-1 text-xs font-semibold cursor-pointer"
                        >
                          Reset
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* MODAL DETAIL JAWABAN PESERTA */}
      {(detailLoading || detailData) && (
        <div
          onClick={() => {
            if (!detailLoading) setDetailData(null);
          }}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900">
                  {detailData
                    ? `Lembar Jawaban — ${detailData.studentName} (${detailData.participantNo})`
                    : "Memuat Lembar Jawaban..."}
                </h3>
                {detailData && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    Nilai: <strong>{detailData.score}</strong> • Benar{" "}
                    {detailData.correctCount}/{detailData.totalQuestions} •
                    Pindah tab: {detailData.tabSwitchCount}x
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetailData(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Tutup
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3">
              {detailLoading ? (
                <p className="text-sm text-slate-500 text-center py-10">
                  Mengambil rincian jawaban peserta...
                </p>
              ) : (
                detailData?.results.map((item) => (
                  <div
                    key={item.questionId}
                    className={`rounded-xl border p-4 space-y-2.5 ${
                      item.isCorrect
                        ? "border-green-200 bg-green-50/30"
                        : "border-red-200 bg-red-50/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-900 text-white px-2 py-0.5 text-xs font-bold">
                          No. {item.order}
                        </span>
                        <span className="text-xs text-slate-500">
                          {item.topic}
                        </span>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          item.isCorrect
                            ? "bg-green-100 text-green-800"
                            : !item.isAnswered
                              ? "bg-slate-200 text-slate-700"
                              : "bg-red-100 text-red-700"
                        }`}
                      >
                        {item.isCorrect
                          ? "✓ Benar"
                          : !item.isAnswered
                            ? "Tidak Dijawab"
                            : "✕ Salah"}
                      </span>
                    </div>

                    <div className="text-xs sm:text-sm text-slate-900">
                      <QuestionContent content={item.text} />
                    </div>

                    {item.questionType === "TRUE_FALSE" ? (
                      <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
                        <table className="min-w-full border-collapse text-xs">
                          <thead className="bg-slate-100">
                            <tr>
                              <th className="border border-slate-300 px-2.5 py-1.5 text-left">
                                Pernyataan
                              </th>
                              <th className="border border-slate-300 px-2.5 py-1.5 text-center w-24">
                                Peserta
                              </th>
                              <th className="border border-slate-300 px-2.5 py-1.5 text-center w-20">
                                Kunci
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {item.options.map((stmt, sIdx) => {
                              const stuArr = Array.isArray(item.studentAnswer)
                                ? (item.studentAnswer as (boolean | null)[])
                                : [];
                              const stuVal = stuArr[sIdx];
                              const keyVal = Boolean(
                                item.correctTrueFalse[sIdx]
                              );
                              return (
                                <tr key={sIdx}>
                                  <td className="border border-slate-300 px-2.5 py-1.5">
                                    <QuestionContent content={stmt} inline />
                                  </td>
                                  <td className="border border-slate-300 px-2.5 py-1.5 text-center font-semibold">
                                    {stuVal === true
                                      ? "Benar"
                                      : stuVal === false
                                        ? "Salah"
                                        : "—"}
                                  </td>
                                  <td className="border border-slate-300 px-2.5 py-1.5 text-center font-bold text-green-800">
                                    {keyVal ? "Benar" : "Salah"}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="space-y-1 text-xs">
                        {item.options.map((opt, optIdx) => {
                          const isKey =
                            item.questionType === "MULTIPLE_CHOICE"
                              ? item.correctAnswerIndices.includes(optIdx)
                              : item.correctAnswerIndex === optIdx;
                          const isChosen =
                            item.questionType === "MULTIPLE_CHOICE"
                              ? Array.isArray(item.studentAnswer) &&
                                (item.studentAnswer as number[]).includes(
                                  optIdx
                                )
                              : item.studentAnswer === optIdx;

                          return (
                            <div
                              key={optIdx}
                              className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                                isKey
                                  ? "border-green-400 bg-green-50 text-green-950 font-medium"
                                  : isChosen
                                    ? "border-red-300 bg-red-50 text-red-900"
                                    : "border-slate-200 bg-white text-slate-700"
                              }`}
                            >
                              <span>
                                <strong>{OPTION_LETTERS[optIdx]}.</strong>{" "}
                                <QuestionContent content={opt} inline />
                              </span>
                              <span className="flex gap-1 shrink-0 text-[10px] font-bold">
                                {isChosen && (
                                  <span className="rounded bg-slate-800 text-white px-1.5 py-0.5">
                                    Peserta
                                  </span>
                                )}
                                {isKey && (
                                  <span className="rounded bg-green-600 text-white px-1.5 py-0.5">
                                    Kunci
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL KONFIRMASI RESET SESI PESERTA */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-bold text-slate-900 text-base">
              Reset Sesi Peserta?
            </h3>
            <p className="text-sm text-slate-600">
              Data pengerjaan atas nama{" "}
              <strong className="text-slate-900">
                {deleteTarget.studentName}
              </strong>{" "}
              ({deleteTarget.participantNo}) akan dihapus. Pada Mode Ujian (1x
              kirim), peserta tersebut akan diizinkan mengerjakan ulang dari
              awal.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                {deleting ? "Menghapus..." : "Ya, Reset Sesi"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
