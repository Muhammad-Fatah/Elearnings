"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { examImportSchema, type ExamImportPayload } from "@/lib/exam-schema";
import { compressImageIfNeeded } from "@/lib/client-image-compress";
import ExamEditor, { type ImageMetaItem } from "@/components/admin/ExamEditor";
import AiQuestionGeneratorPanel, {
  type ReferenceExamOption,
} from "@/components/admin/AiQuestionGeneratorPanel";

type UploadItem = {
  id: string;
  file: File;
  role: "soal" | "kunci";
};

type JobChunkStatus = {
  id: string;
  chunkIndex: number;
  label: string;
  startPage: number;
  endPage: number;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  attempts: number;
  modelUsed: string | null;
  questionCount: number;
  errorMessage: string | null;
};

type JobResultPayload = {
  data: ExamImportPayload;
  pageImages: string[];
  imageMeta: ImageMetaItem[];
  draftExamId: string | null;
  draftCode: string | null;
  usedAi: boolean;
};

type ImportJobSnapshot = {
  id: string;
  examId: string | null;
  mode: string;
  status:
    | "PENDING"
    | "EXTRACTING_KEY"
    | "PROCESSING"
    | "COMPLETED"
    | "PARTIAL_FAILED"
    | "FAILED"
    | "CANCELLED";
  percent: number;
  totalPages: number;
  totalChunks: number;
  completedChunks: number;
  failedChunks: number;
  extractedCount: number;
  progressMessage: string;
  errorMessage: string | null;
  chunks: JobChunkStatus[];
  result: JobResultPayload | null;
};

interface Props {
  initialJobId?: string;
  initialMode?: "auto" | "ai" | "json";
  referenceExams?: ReferenceExamOption[];
}

export default function ImportClient({
  initialJobId = "",
  initialMode = "auto",
  referenceExams = [],
}: Props) {
  const [mode, setMode] = useState<"auto" | "ai" | "json">(initialMode);

  // State Mode Otomatis (Async Job Queue)
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [note, setNote] = useState("");
  const [autoCrop, setAutoCrop] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadStatusText, setUploadStatusText] = useState("");

  // State Background Job Polling
  const [activeJobId, setActiveJobId] = useState<string>(initialJobId);
  const [jobSnapshot, setJobSnapshot] = useState<ImportJobSnapshot | null>(
    null
  );
  const [jobActionBusy, setJobActionBusy] = useState(false);

  // State Mode Cadangan (Paste JSON)
  const [rawJson, setRawJson] = useState("");

  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [draft, setDraft] = useState<ExamImportPayload | null>(null);
  const [draftExamId, setDraftExamId] = useState<string | null>(null);
  const [draftCode, setDraftCode] = useState("");
  const [pageImages, setPageImages] = useState<string[]>([]);
  const [imageMeta, setImageMeta] = useState<ImageMetaItem[]>([]);

  const syncUrlJobParam = useCallback((jobId: string | null) => {
    try {
      const url = new URL(window.location.href);
      if (jobId) {
        url.searchParams.set("job", jobId);
      } else {
        url.searchParams.delete("job");
      }
      window.history.replaceState(null, "", url.pathname + url.search);
    } catch {
      // Abaikan jika browser membatasi history API
    }
  }, []);

  const applyResultToEditor = useCallback(
    (res: JobResultPayload) => {
      setDraft(res.data);
      setDraftExamId(res.draftExamId ?? null);
      setDraftCode(res.draftCode ?? "");
      setPageImages(Array.isArray(res.pageImages) ? res.pageImages : []);
      setImageMeta(Array.isArray(res.imageMeta) ? res.imageMeta : []);
      setActiveJobId("");
      setJobSnapshot(null);
      syncUrlJobParam(null);
    },
    [syncUrlJobParam]
  );

  // Polling status job dari server setiap 2,5 detik (bebas timeout Cloudflare!)
  useEffect(() => {
    if (!activeJobId) return;

    let cancelled = false;
    let timerId: number | null = null;

    const poll = async () => {
      try {
        const res = await fetch(
          `/api/admin/import-jobs/${encodeURIComponent(activeJobId)}`,
          { cache: "no-store" }
        );
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;

        if (!res.ok) {
          setParseErrors([data.error || "Gagal memuat status proses impor."]);
          setActiveJobId("");
          setJobSnapshot(null);
          syncUrlJobParam(null);
          return;
        }

        const snap = data as ImportJobSnapshot;
        setJobSnapshot(snap);

        if (snap.status === "COMPLETED" && snap.result) {
          applyResultToEditor(snap.result);
          return;
        }

        const isRunning =
          snap.status === "PENDING" ||
          snap.status === "EXTRACTING_KEY" ||
          snap.status === "PROCESSING";

        if (isRunning && !cancelled) {
          timerId = window.setTimeout(poll, 2500);
        }
      } catch {
        // Jaringan klien sempat putus — tetap coba poll lagi 4 detik kemudian
        if (!cancelled) {
          timerId = window.setTimeout(poll, 4000);
        }
      }
    };

    void poll();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [activeJobId, applyResultToEditor, syncUrlJobParam]);

  function inferDefaultRole(filename: string): "soal" | "kunci" {
    const lower = filename.toLowerCase();
    const looksLikeKey =
      /(?:^|[\s._-])(kunci|answer[\s._-]?key)(?:$|[\s._-])/.test(lower) ||
      lower.includes("kunci_jawaban") ||
      lower.includes("kunci-jawaban") ||
      lower.includes("kunci jawaban");
    const alsoMentionsSoal = /(?:^|[\s._-])soal(?:$|[\s._-])/.test(lower);
    return looksLikeKey && !alsoMentionsSoal ? "kunci" : "soal";
  }

  function handleAddFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList).map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
      file,
      role: inferDefaultRole(file.name),
    }));
    setUploadItems((prev) => [...prev, ...incoming].slice(0, 50));
    setParseErrors([]);
  }

  function moveFile(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= uploadItems.length) return;
    setUploadItems((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function toggleFileRole(index: number) {
    setUploadItems((prev) =>
      prev.map((item, i) =>
        i === index
          ? { ...item, role: item.role === "soal" ? "kunci" : "soal" }
          : item
      )
    );
  }

  function removeFile(index: number) {
    setUploadItems((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleAutoExtract() {
    if (uploadItems.length === 0) {
      setParseErrors([
        "Pilih minimal 1 file PDF, foto lembar soal, atau Excel terlebih dahulu.",
      ]);
      return;
    }

    setUploading(true);
    setUploadStatusText("Menyiapkan & mengompresi foto jika diperlukan...");
    setParseErrors([]);

    try {
      const formData = new FormData();

      for (let i = 0; i < uploadItems.length; i++) {
        const item = uploadItems[i];
        const prepared = await compressImageIfNeeded(item.file);
        formData.append("files", prepared);
      }

      formData.append(
        "fileRoles",
        JSON.stringify(uploadItems.map((i) => i.role))
      );
      formData.append("autoCrop", String(autoCrop));
      formData.append("mode", "CREATE_DRAFT");
      if (note.trim()) formData.append("note", note.trim());

      setUploadStatusText("Mengunggah file ke server...");

      const res = await fetch("/api/admin/import-jobs", {
        method: "POST",
        body: formData,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const list = [data.error || "Gagal memulai proses impor soal."];
        if (Array.isArray(data.details)) list.push(...data.details);
        setParseErrors(list);
        return;
      }

      if (data.instant && data.data) {
        applyResultToEditor({
          data: data.data as ExamImportPayload,
          pageImages: Array.isArray(data.pageImages) ? data.pageImages : [],
          imageMeta: Array.isArray(data.imageMeta) ? data.imageMeta : [],
          draftExamId: data.draftExamId ?? null,
          draftCode: data.draftCode ?? null,
          usedAi: false,
        });
        return;
      }

      if (data.jobId) {
        setJobSnapshot(null);
        setActiveJobId(String(data.jobId));
        syncUrlJobParam(String(data.jobId));
      } else {
        setParseErrors(["Server tidak mengembalikan ID antrean impor."]);
      }
    } catch {
      setParseErrors([
        "Gagal terhubung ke server saat mengunggah file. Periksa koneksi internet Anda.",
      ]);
    } finally {
      setUploading(false);
      setUploadStatusText("");
    }
  }

  async function handleRetryFailedChunks() {
    if (!activeJobId || jobActionBusy) return;
    setJobActionBusy(true);
    setParseErrors([]);
    try {
      const res = await fetch(
        `/api/admin/import-jobs/${encodeURIComponent(activeJobId)}/retry`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setParseErrors([data.error || "Gagal mengulang bagian yang gagal."]);
        return;
      }
      // Paksa efek polling mulai ulang
      const id = activeJobId;
      setActiveJobId("");
      setTimeout(() => setActiveJobId(id), 50);
    } catch {
      setParseErrors(["Gagal terhubung ke server."]);
    } finally {
      setJobActionBusy(false);
    }
  }

  async function handleOpenPartialResult() {
    if (!activeJobId || jobActionBusy) return;
    setJobActionBusy(true);
    setParseErrors([]);
    try {
      const res = await fetch(
        `/api/admin/import-jobs/${encodeURIComponent(activeJobId)}/finalize`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.result) {
        setParseErrors([data.error || "Gagal membuka hasil sebagian."]);
        return;
      }
      applyResultToEditor(data.result as JobResultPayload);
    } catch {
      setParseErrors(["Gagal terhubung ke server."]);
    } finally {
      setJobActionBusy(false);
    }
  }

  async function handleCancelJob() {
    if (!activeJobId || jobActionBusy) return;
    setJobActionBusy(true);
    try {
      await fetch(
        `/api/admin/import-jobs/${encodeURIComponent(activeJobId)}/cancel`,
        { method: "POST" }
      );
    } catch {
      // Abaikan error network saat cancel
    } finally {
      setActiveJobId("");
      setJobSnapshot(null);
      syncUrlJobParam(null);
      setJobActionBusy(false);
    }
  }

  function handleValidateJson() {
    setParseErrors([]);
    const cleaned = rawJson
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "");

    let parsedObj: unknown;
    try {
      parsedObj = JSON.parse(cleaned);
    } catch (err) {
      setParseErrors([
        "Format JSON tidak valid: " +
          (err instanceof Error
            ? err.message
            : "periksa tanda kutip dan koma."),
      ]);
      return;
    }

    const result = examImportSchema.safeParse(parsedObj);
    if (!result.success) {
      setParseErrors(
        result.error.issues.map(
          (i) => `${i.path.join(".") || "root"}: ${i.message}`
        )
      );
      return;
    }

    setDraftExamId(null);
    setDraftCode("");
    setPageImages([]);
    setImageMeta([]);
    setDraft(result.data);
  }

  const isJobRunning =
    Boolean(activeJobId) &&
    (!jobSnapshot ||
      jobSnapshot.status === "PENDING" ||
      jobSnapshot.status === "EXTRACTING_KEY" ||
      jobSnapshot.status === "PROCESSING");

  const isBusy = uploading || Boolean(activeJobId);

  return (
    <main className="min-h-screen bg-slate-100 pb-16">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Buat Paket Ujian Baru</h1>
          <p className="text-xs text-slate-300">
            Unggah PDF/foto/Excel, buat soal otomatis dengan AI (berbasis topik
            atau acuan paket tersimpan), atau impor JSON.
          </p>
        </div>
        <Link
          href="/admin"
          className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3 py-2 text-sm"
        >
          ← Kembali ke Dashboard
        </Link>
      </header>

      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {!draft ? (
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            {/* PANEL PEMANTAUAN JOB BACKGROUND */}
            {activeJobId ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <h2 className="font-bold text-slate-900 text-base">
                      {jobSnapshot?.status === "PARTIAL_FAILED"
                        ? "Sebagian Bagian Gagal Diproses"
                        : jobSnapshot?.status === "FAILED"
                          ? "Proses Ekstraksi Gagal"
                          : jobSnapshot?.status === "CANCELLED"
                            ? "Proses Dibatalkan"
                            : "Memproses Dokumen di Server..."}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {jobSnapshot
                        ? `${
                            jobSnapshot.totalPages > 0
                              ? `${jobSnapshot.totalPages} halaman • `
                              : ""
                          }${jobSnapshot.completedChunks}/${jobSnapshot.totalChunks} bagian selesai • ${jobSnapshot.extractedCount} soal tersimpan sementara`
                        : "Menghubungkan ke status antrean server..."}
                    </p>
                  </div>

                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${
                      jobSnapshot?.status === "PARTIAL_FAILED"
                        ? "bg-amber-100 text-amber-900"
                        : jobSnapshot?.status === "FAILED"
                          ? "bg-red-100 text-red-800"
                          : jobSnapshot?.status === "CANCELLED"
                            ? "bg-slate-200 text-slate-700"
                            : "bg-blue-100 text-blue-800"
                    }`}
                  >
                    {jobSnapshot?.percent ?? 5}%
                  </span>
                </div>

                {/* Progress Bar */}
                <div className="space-y-1.5">
                  <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ease-out ${
                        jobSnapshot?.status === "FAILED"
                          ? "bg-red-500"
                          : jobSnapshot?.status === "PARTIAL_FAILED"
                            ? "bg-amber-500"
                            : "bg-blue-600"
                      }`}
                      style={{ width: `${jobSnapshot?.percent ?? 5}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-700 flex items-center gap-2">
                    {isJobRunning && (
                      <span className="inline-block h-2 w-2 rounded-full bg-blue-600 animate-pulse shrink-0" />
                    )}
                    <span>
                      {jobSnapshot?.progressMessage ||
                        "Menyiapkan antrean pemrosesan di server..."}
                    </span>
                  </p>
                </div>

                {isJobRunning && (
                  <div className="rounded-lg bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs text-blue-900">
                    <strong>Aman di-refresh / ditutup:</strong> Pemrosesan
                    berjalan di latar belakang server (5 halaman per bagian,
                    hemat RAM). Jika koneksi internet Anda terputus sebentar,
                    proses di server tetap lanjut.
                  </div>
                )}

                {/* Grid Status Per Bagian (Chunk) */}
                {jobSnapshot && jobSnapshot.chunks.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-700">
                      Status Per Bagian Dokumen:
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                      {jobSnapshot.chunks.map((c) => {
                        const cls =
                          c.status === "COMPLETED"
                            ? "bg-green-50 border-green-300 text-green-900"
                            : c.status === "PROCESSING"
                              ? "bg-blue-50 border-blue-400 text-blue-900"
                              : c.status === "FAILED"
                                ? "bg-red-50 border-red-300 text-red-900"
                                : "bg-slate-50 border-slate-200 text-slate-500";
                        return (
                          <div
                            key={c.id}
                            title={c.errorMessage || c.label}
                            className={`rounded-lg border px-3 py-2 text-xs ${cls}`}
                          >
                            <div className="flex items-center justify-between gap-1 font-semibold">
                              <span>{c.label}</span>
                              <span>
                                {c.status === "COMPLETED"
                                  ? "✓"
                                  : c.status === "PROCESSING"
                                    ? "⏳"
                                    : c.status === "FAILED"
                                      ? "✕"
                                      : "•"}
                              </span>
                            </div>
                            <p className="text-[11px] opacity-80 mt-0.5 truncate">
                              {c.status === "COMPLETED"
                                ? `${c.questionCount} soal`
                                : c.status === "PROCESSING"
                                  ? "Sedang dibaca AI..."
                                  : c.status === "FAILED"
                                    ? c.errorMessage || "Gagal"
                                    : "Antre"}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {jobSnapshot?.errorMessage && (
                  <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
                    {jobSnapshot.errorMessage}
                  </div>
                )}

                {/* Tombol Aksi Job */}
                <div className="flex items-center gap-2.5 flex-wrap pt-2 border-t border-slate-100">
                  {(jobSnapshot?.status === "PARTIAL_FAILED" ||
                    jobSnapshot?.status === "FAILED") && (
                    <button
                      type="button"
                      disabled={jobActionBusy}
                      onClick={handleRetryFailedChunks}
                      className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
                    >
                      {jobActionBusy
                        ? "Memulai ulang..."
                        : "↻ Ulangi Bagian Gagal Saja"}
                    </button>
                  )}

                  {jobSnapshot &&
                    jobSnapshot.completedChunks > 0 &&
                    (jobSnapshot.status === "PARTIAL_FAILED" ||
                      jobSnapshot.status === "FAILED") && (
                      <button
                        type="button"
                        disabled={jobActionBusy}
                        onClick={handleOpenPartialResult}
                        className="rounded-lg border border-green-600 bg-green-50 hover:bg-green-100 text-green-800 px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Tetap Buka {jobSnapshot.extractedCount} Soal di Editor →
                      </button>
                    )}

                  <button
                    type="button"
                    disabled={jobActionBusy}
                    onClick={handleCancelJob}
                    className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {isJobRunning ? "Batalkan Proses" : "Kembali ke Form Upload"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between border-b border-slate-200 flex-wrap gap-2">
                  <div className="flex gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setMode("auto");
                        setParseErrors([]);
                      }}
                      className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition cursor-pointer disabled:opacity-50 ${
                        mode === "auto"
                          ? "border-blue-700 text-blue-700"
                          : "border-transparent text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      Upload PDF / Foto / Excel
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setMode("ai");
                        setParseErrors([]);
                      }}
                      className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5 ${
                        mode === "ai"
                          ? "border-indigo-700 text-indigo-700"
                          : "border-transparent text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      <span>Buat Soal Otomatis (AI)</span>
                      <span className="rounded-full bg-indigo-100 text-indigo-800 px-1.5 py-0.5 text-[10px] font-bold">
                        Baru
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setMode("json");
                        setParseErrors([]);
                      }}
                      className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition cursor-pointer disabled:opacity-50 ${
                        mode === "json"
                          ? "border-blue-700 text-blue-700"
                          : "border-transparent text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      Import JSON (Cadangan)
                    </button>
                  </div>

                  {mode === "auto" && (
                    <a
                      href="/api/admin/template-excel"
                      className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 px-3 py-1.5 text-xs font-semibold"
                    >
                      ↓ Download Template Excel (Instan, 0 Token AI)
                    </a>
                  )}
                </div>

                {mode === "ai" ? (
                  <AiQuestionGeneratorPanel
                    referenceExams={referenceExams}
                    disabled={isBusy}
                    onGenerated={({ data, draftExamId: newId, draftCode: newCode }) => {
                      setParseErrors([]);
                      setDraft(data);
                      setDraftExamId(newId);
                      setDraftCode(newCode ?? "");
                      setPageImages([]);
                      setImageMeta(
                        data.questions.map(() => ({
                          page: 0,
                          box: [],
                          parts: [],
                        }))
                      );
                    }}
                  />
                ) : mode === "auto" ? (
                  <div className="space-y-4">
                    <label
                      className={`block border-2 border-dashed rounded-xl p-8 text-center transition bg-slate-50 ${
                        isBusy
                          ? "border-slate-200 opacity-60 cursor-not-allowed"
                          : "border-slate-300 hover:border-blue-500 cursor-pointer"
                      }`}
                    >
                      <input
                        type="file"
                        multiple
                        disabled={isBusy}
                        accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.csv,application/pdf,image/jpeg,image/png,image/webp"
                        onChange={(e) => {
                          handleAddFiles(e.target.files);
                          e.target.value = "";
                        }}
                        className="hidden"
                      />
                      <p className="font-semibold text-slate-800">
                        Klik untuk memilih PDF (hingga 100 halaman), beberapa
                        foto lembar soal, atau file Excel
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        File akan diproses otomatis di server per 5 halaman
                        (tahan putus koneksi &amp; bisa dilanjutkan jika ada
                        bagian gagal). Bisa digabung dengan lampiran Kunci
                        Jawaban.
                      </p>
                    </label>

                    {/* DAFTAR FILE + PENGATUR URUTAN & PERAN */}
                    {uploadItems.length > 0 && (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-800">
                            Urutan File ({uploadItems.length} file) — geser
                            naik/turun jika urutan halaman foto belum sesuai:
                          </span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setUploadItems([])}
                            className="text-red-600 hover:underline cursor-pointer disabled:opacity-50"
                          >
                            Kosongkan
                          </button>
                        </div>

                        <ul className="space-y-1.5">
                          {uploadItems.map((item, idx) => (
                            <li
                              key={item.id}
                              className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono font-bold text-slate-400 w-5">
                                  {idx + 1}.
                                </span>
                                <span className="truncate font-medium text-slate-800">
                                  {item.file.name}
                                </span>
                                <span className="text-slate-400 shrink-0">
                                  ({(item.file.size / 1024 / 1024).toFixed(2)}{" "}
                                  MB)
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => toggleFileRole(idx)}
                                  title="Klik untuk ganti peran file"
                                  className={`rounded-full px-2.5 py-0.5 font-semibold cursor-pointer ${
                                    item.role === "kunci"
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-blue-100 text-blue-800"
                                  }`}
                                >
                                  {item.role === "kunci"
                                    ? "Kunci Jawaban"
                                    : "Lembar Soal"}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || idx === 0}
                                  onClick={() => moveFile(idx, -1)}
                                  className="rounded border border-slate-300 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    isBusy || idx === uploadItems.length - 1
                                  }
                                  onClick={() => moveFile(idx, 1)}
                                  className="rounded border border-slate-300 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                                >
                                  ↓
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => removeFile(idx)}
                                  className="text-red-600 hover:underline px-1 cursor-pointer disabled:opacity-30"
                                >
                                  ✕
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Catatan Tambahan (opsional)
                        </label>
                        <input
                          type="text"
                          disabled={isBusy}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Contoh: Tryout IPAS Kelas 6 SD, durasi 60 menit, KKM 75"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-100"
                        />
                      </div>

                      <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={isBusy}
                          checked={autoCrop}
                          onChange={(e) => setAutoCrop(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          <strong className="text-slate-900">
                            Potong gambar otomatis (AI)
                          </strong>
                          <span className="block text-[11px] text-slate-500">
                            Matikan jika ingin memotong gambar secara manual
                            1-klik di editor soal.
                          </span>
                        </span>
                      </label>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy || uploadItems.length === 0}
                      onClick={handleAutoExtract}
                      className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold px-6 py-2.5 text-sm cursor-pointer"
                    >
                      {uploading
                        ? uploadStatusText || "Mengunggah..."
                        : "Proses & Ekstrak Soal Otomatis →"}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <p className="text-xs text-slate-500">
                      Gunakan tab ini jika ingin menempel langsung output JSON
                      dari{" "}
                      <span className="font-mono">cbt-json-extractor</span>.
                    </p>
                    <textarea
                      rows={12}
                      value={rawJson}
                      onChange={(e) => setRawJson(e.target.value)}
                      placeholder='Tempel JSON di sini... contoh: { "meta": { ... }, "questions": [ ... ] }'
                      className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      onClick={handleValidateJson}
                      className="rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold px-5 py-2.5 text-sm cursor-pointer"
                    >
                      Validasi &amp; Buka Editor Soal →
                    </button>
                  </div>
                )}
              </>
            )}

            {parseErrors.length > 0 && (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700 space-y-1">
                <p className="font-semibold">Terjadi kendala:</p>
                <ul className="list-disc pl-5 text-xs space-y-0.5">
                  {parseErrors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        ) : (
          <ExamEditor
            examId={draftExamId}
            initialCode={draftCode}
            initialStatus="DRAFT"
            initialDraft={draft}
            initialPageImages={pageImages}
            initialImageMeta={imageMeta}
            onResetUpload={() => {
              setDraft(null);
              setDraftExamId(null);
              setDraftCode("");
              setUploadItems([]);
              setPageImages([]);
              setImageMeta([]);
              setActiveJobId("");
              setJobSnapshot(null);
              syncUrlJobParam(null);
            }}
          />
        )}
      </div>
    </main>
  );
}
