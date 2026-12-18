"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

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
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function handleCopyLink(code: string) {
    const url = `${window.location.origin}/ujian/${code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2200);
    } catch {
      window.prompt("Salin tautan ujian berikut:", url);
    }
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
        setError(d.error || "Gagal mengubah status paket.");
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
        setError(data.error || "Gagal menduplikasi paket.");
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

  async function handleDelete(exam: DashboardExamItem) {
    const ok = window.confirm(
      `Hapus paket "${exam.title}" beserta seluruh soal dan riwayat nilai pesertanya?`
    );
    if (!ok) return;

    setBusyId(exam.id);
    setError("");
    try {
      const res = await fetch(`/api/admin/exams/${exam.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Gagal menghapus paket.");
        return;
      }
      setExams((prev) => prev.filter((e) => e.id !== exam.id));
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
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyLink(justPublishedCode)}
              className="rounded-lg bg-green-700 hover:bg-green-800 text-white px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {copiedCode === justPublishedCode
                ? "✓ Link Tersalin!"
                : "Salin Link Ujian Siswa"}
            </button>
            <Link
              href={`/ujian/${justPublishedCode}`}
              className="rounded-lg border border-green-700 text-green-800 hover:bg-green-100 px-3.5 py-1.5 text-xs font-semibold"
            >
              Buka Ujian →
            </Link>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <h2 className="font-bold text-slate-800">
            Daftar Paket Ujian ({exams.length})
          </h2>
          <a
            href="/api/admin/template-excel"
            className="text-xs font-semibold text-emerald-700 hover:underline"
          >
            ↓ Download Template Excel Soal
          </a>
        </div>

        {exams.length === 0 ? (
          <p className="text-sm text-slate-500">
            Belum ada paket ujian. Klik{" "}
            <strong>+ Buat Paket Soal</strong> untuk mengunggah PDF, foto, atau
            Excel soal pertama.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200">
            {exams.map((exam) => {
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
                            : "Draft"}
                      </span>
                      <span className="rounded-full bg-slate-100 text-slate-600 px-2 py-0.5 text-[11px] font-medium">
                        {exam.mode === "EXAM" ? "Ujian (1x)" : "Latihan"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Kode:{" "}
                      <span className="font-mono font-bold text-slate-800">
                        {exam.code}
                      </span>{" "}
                      • {exam.subject} ({exam.level}) • {exam.questionCount}{" "}
                      soal • {exam.durationMinutes} mnt • {exam.attemptCount}{" "}
                      peserta
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => handleCopyLink(exam.code)}
                      className="rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      {copiedCode === exam.code ? "✓ Tersalin" : "Salin Link"}
                    </button>
                    <Link
                      href={`/admin/exams/${exam.id}/edit`}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      Edit Soal
                    </Link>
                    <Link
                      href={`/admin/exams/${exam.id}/results`}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      Rekap ({exam.attemptCount})
                    </Link>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleStatus(exam)}
                      className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {exam.status === "PUBLISHED" ? "Tutup" : "Aktifkan"}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDuplicate(exam)}
                      title="Buat salinan paket untuk kelas/guru lain"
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
                      onClick={() => handleDelete(exam)}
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
    </div>
  );
}
