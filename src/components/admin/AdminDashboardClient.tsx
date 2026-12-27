"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

export type DashboardExamItem = {
  id: string;
  code: string;
  title: string;
  subject: string;
  level: string;
  durationMinutes: number;
  mode: string;
  status: string;
  questionCount: number;
  attemptCount: number;
  createdAt: string;
};

interface Props {
  initialExams: DashboardExamItem[];
  justPublishedCode?: string;
}

export default function AdminDashboardClient({
  initialExams,
  justPublishedCode = "",
}: Props) {
  const router = useRouter();
  const [exams, setExams] = useState<DashboardExamItem[]>(initialExams);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "ALL" | "PUBLISHED" | "DRAFT" | "CLOSED"
  >("ALL");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DashboardExamItem | null>(
    null
  );
  const [error, setError] = useState("");

  const counts = useMemo(
    () => ({
      ALL: exams.length,
      PUBLISHED: exams.filter((e) => e.status === "PUBLISHED").length,
      DRAFT: exams.filter((e) => e.status === "DRAFT").length,
      CLOSED: exams.filter((e) => e.status === "CLOSED").length,
    }),
    [exams]
  );

  const filteredExams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return exams.filter((exam) => {
      if (statusFilter !== "ALL" && exam.status !== statusFilter) return false;
      if (!q) return true;
      return (
        exam.title.toLowerCase().includes(q) ||
        exam.code.toLowerCase().includes(q) ||
        exam.subject.toLowerCase().includes(q) ||
        exam.level.toLowerCase().includes(q)
      );
    });
  }, [exams, searchQuery, statusFilter]);

  async function copyText(key: string, text: string, fallbackPrompt: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2200);
    } catch {
      window.prompt(fallbackPrompt, text);
    }
  }

  async function handleCopyLink(code: string) {
    const url = `${window.location.origin}/ujian/${code}`;
    await copyText(`link:${code}`, url, "Salin tautan ujian berikut:");
  }

  async function handleCopyCode(code: string) {
    await copyText(`code:${code}`, code, "Salin kode ruang berikut:");
  }

  async function handleToggleStatus(exam: DashboardExamItem) {
    const nextStatus = exam.status === "PUBLISHED" ? "CLOSED" : "PUBLISHED";
    setBusyId(exam.id);
    setError("");
    try {
      const res = await fetch(`/api/admin/exams/${exam.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Gagal mengubah status paket ujian.");
        return;
      }
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? { ...e, status: nextStatus } : e))
      );
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDuplicate(exam: DashboardExamItem) {
    setBusyId(exam.id);
    setError("");
    try {
      const res = await fetch(`/api/admin/exams/${exam.id}/duplicate`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Gagal menduplikasi paket ujian.");
        return;
      }
      router.push(`/admin/exams/${data.id}/edit`);
      router.refresh();
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setError("");
    try {
      const res = await fetch(`/api/admin/exams/${deleteTarget.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Gagal menghapus paket ujian.");
        return;
      }
      setExams((prev) => prev.filter((e) => e.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      {justPublishedCode && (
        <div className="rounded-xl bg-green-50 border border-green-300 px-5 py-4 flex items-center justify-between flex-wrap gap-3">
          <div className="text-sm text-green-900">
            <strong>Paket ujian berhasil diterbitkan!</strong> Kode ruang:{" "}
            <span className="font-mono font-bold">{justPublishedCode}</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => handleCopyCode(justPublishedCode)}
              className="rounded-lg border border-green-700 bg-white hover:bg-green-100 text-green-800 px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {copiedKey === `code:${justPublishedCode}`
                ? "✓ Kode Tersalin"
                : "Salin Kode"}
            </button>
            <button
              type="button"
              onClick={() => handleCopyLink(justPublishedCode)}
              className="rounded-lg bg-green-700 hover:bg-green-800 text-white px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {copiedKey === `link:${justPublishedCode}`
                ? "✓ Tautan Tersalin!"
                : "Salin Tautan Ujian"}
            </button>
            <Link
              href={`/ujian/${justPublishedCode}`}
              className="rounded-lg border border-green-700 text-green-800 hover:bg-green-100 px-3.5 py-1.5 text-xs font-semibold"
            >
              Buka Ruang →
            </Link>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <h2 className="font-bold text-slate-800">
            Daftar Paket Ujian ({filteredExams.length}
            {filteredExams.length !== exams.length ? ` dari ${exams.length}` : ""}
            )
          </h2>
          <a
            href="/api/admin/template-excel"
            className="text-xs font-semibold text-emerald-700 hover:underline"
          >
            ↓ Unduh Template Excel Soal
          </a>
        </div>

        {/* BAR PENCARIAN & FILTER STATUS */}
        {exams.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5 pb-3 border-b border-slate-100">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari judul, kode ruang, mata pelajaran, atau tingkat..."
              className="flex-1 min-w-52 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
              {(
                [
                  ["ALL", `Semua (${counts.ALL})`],
                  ["PUBLISHED", `Aktif (${counts.PUBLISHED})`],
                  ["DRAFT", `Draf (${counts.DRAFT})`],
                  ["CLOSED", `Ditutup (${counts.CLOSED})`],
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
          </div>
        )}

        {exams.length === 0 ? (
          <p className="text-sm text-slate-500">
            Belum ada paket ujian. Klik{" "}
            <strong>+ Buat Paket Ujian</strong> untuk mengunggah PDF, foto, atau
            Excel soal pertama.
          </p>
        ) : filteredExams.length === 0 ? (
          <p className="text-sm text-slate-500 py-4 text-center">
            Tidak ada paket ujian yang cocok dengan pencarian atau filter.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200">
            {filteredExams.map((exam) => {
              const isBusy = busyId === exam.id;
              return (
                <li
                  key={exam.id}
                  className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-slate-900">
                        {exam.title}
                      </p>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          exam.status === "PUBLISHED"
                            ? "bg-green-100 text-green-800"
                            : exam.status === "CLOSED"
                              ? "bg-slate-200 text-slate-700"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {exam.status === "PUBLISHED"
                          ? "Aktif"
                          : exam.status === "CLOSED"
                            ? "Ditutup"
                            : "Draf"}
                      </span>
                      <span className="rounded-full bg-slate-100 text-slate-600 px-2 py-0.5 text-[11px] font-medium">
                        {exam.mode === "EXAM" ? "Ujian (1x)" : "Latihan"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Kode:{" "}
                      <button
                        type="button"
                        onClick={() => handleCopyCode(exam.code)}
                        title="Klik untuk menyalin kode ruang"
                        className="font-mono font-bold text-slate-800 hover:text-blue-700 underline decoration-dotted cursor-pointer"
                      >
                        {copiedKey === `code:${exam.code}`
                          ? "✓ Tersalin"
                          : exam.code}
                      </button>{" "}
                      • {exam.subject} ({exam.level}) • {exam.questionCount}{" "}
                      soal • {exam.durationMinutes} mnt • {exam.attemptCount}{" "}
                      peserta
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {exam.status === "PUBLISHED" && (
                      <Link
                        href={`/ujian/${exam.code}`}
                        target="_blank"
                        className="rounded-lg bg-slate-900 hover:bg-slate-800 text-white px-2.5 py-1.5 text-xs font-semibold"
                      >
                        Buka
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyLink(exam.code)}
                      className="rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      {copiedKey === `link:${exam.code}`
                        ? "✓ Tersalin"
                        : "Salin Tautan"}
                    </button>
                    <Link
                      href={`/admin/exams/${exam.id}/edit`}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      Sunting
                    </Link>
                    <Link
                      href={`/admin/exams/${exam.id}/results`}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      Laporan ({exam.attemptCount})
                    </Link>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleStatus(exam)}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {exam.status === "PUBLISHED" ? "Tutup" : "Terbitkan"}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDuplicate(exam)}
                      title="Buat salinan paket untuk kelas atau sesi lain"
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Duplikasi
                    </button>
                    <a
                      href={`/api/admin/exams/${exam.id}/export-excel`}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      Excel
                    </a>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setDeleteTarget(exam)}
                      className="rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-2.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Hapus
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* MODAL KONFIRMASI HAPUS PAKET */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-bold text-slate-900 text-base">
              Hapus Paket Ujian?
            </h3>
            <p className="text-sm text-slate-600">
              Paket{" "}
              <strong className="text-slate-900">{deleteTarget.title}</strong> (
              <span className="font-mono">{deleteTarget.code}</span>) beserta{" "}
              <strong>{deleteTarget.questionCount} soal</strong> dan{" "}
              <strong>{deleteTarget.attemptCount} riwayat peserta</strong> akan
              dihapus permanen.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={busyId === deleteTarget.id}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={busyId === deleteTarget.id}
                onClick={handleConfirmDelete}
                className="rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                {busyId === deleteTarget.id ? "Menghapus..." : "Ya, Hapus Permanen"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
