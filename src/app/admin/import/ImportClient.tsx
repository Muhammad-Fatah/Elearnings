"use client";

import Link from "next/link";
import { useState } from "react";
import { examImportSchema, type ExamImportPayload } from "@/lib/exam-schema";
import { splitPdfIfNeeded } from "@/lib/pdf-chunker";
import ExamEditor, { type ImageMetaItem } from "@/components/admin/ExamEditor";

const MAX_PAGES_PER_BATCH = 15;

const EXTRACT_STAGES = [
  { label: "Siapkan File", min: 1, done: 15 },
  { label: "Baca Dokumen", min: 15, done: 73 },
  { label: "Deteksi Gambar", min: 73, done: 90 },
  { label: "Potong Gambar", min: 90, done: 96 },
  { label: "Simpan Draft", min: 96, done: 100 },
];

type UploadItem = {
  id: string;
  file: File;
  role: "soal" | "kunci";
};

type ExtractBatch = {
  label: string;
  items: { file: File; role: "soal" | "kunci" }[];
};

type BatchResult = {
  data: ExamImportPayload;
  pageImages: string[];
  imageMeta: ImageMetaItem[];
  draftExamId: string | null;
  draftCode: string;
};

type StreamEvent =
  | { type: "progress"; percent?: number; message?: string }
  | {
      type: "done";
      data?: ExamImportPayload;
      pageImages?: string[];
      imageMeta?: ImageMetaItem[];
      draftExamId?: string | null;
      draftCode?: string | null;
      usedAi?: boolean;
    }
  | { type: "error"; error?: string; details?: string[] };

export default function ImportClient() {
  const [mode, setMode] = useState<"auto" | "json">("auto");

  // State Mode Otomatis (1 Wadah: PDF + Multi-Foto + Excel)
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [note, setNote] = useState("");
  const [autoCrop, setAutoCrop] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressMessage, setProgressMessage] = useState("");

  // State Mode Cadangan (Paste JSON)
  const [rawJson, setRawJson] = useState("");

  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [draft, setDraft] = useState<ExamImportPayload | null>(null);
  const [draftExamId, setDraftExamId] = useState<string | null>(null);
  const [draftCode, setDraftCode] = useState("");
  const [pageImages, setPageImages] = useState<string[]>([]);
  const [imageMeta, setImageMeta] = useState<ImageMetaItem[]>([]);

  function handleAddFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList).map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
      file,
      role: "soal" as const,
    }));
    setUploadItems((prev) => [...prev, ...incoming].slice(0, 25));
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

  async function runSingleBatch(
    batch: ExtractBatch,
    createDraft: boolean,
    onProgress: (percent: number, message: string) => void
  ): Promise<BatchResult> {
    const formData = new FormData();
    batch.items.forEach((item) => formData.append("files", item.file));
    formData.append(
      "fileRoles",
      JSON.stringify(batch.items.map((i) => i.role))
    );
    formData.append("autoCrop", String(autoCrop));
    formData.append("createDraft", String(createDraft));
    if (note.trim()) formData.append("note", note.trim());

    const res = await fetch("/api/admin/extract", {
      method: "POST",
      body: formData,
    });

    const contentType = res.headers.get("content-type") || "";
    if (!res.ok || !contentType.includes("application/x-ndjson")) {
      const data = await res.json().catch(() => ({}));
      const list = [data.error || "Gagal memproses file."];
      if (Array.isArray(data.details)) list.push(...data.details);
      throw list;
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw ["Browser tidak mendukung pembacaan progres secara langsung."];
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let result: BatchResult | null = null;
    let streamErrors: string[] | null = null;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event: StreamEvent;
      try {
        event = JSON.parse(trimmed) as StreamEvent;
      } catch {
        return;
      }

      if (event.type === "progress") {
        const pct = Math.max(0, Math.min(100, Number(event.percent ?? 0)));
        onProgress(pct, event.message || "Memproses...");
      } else if (event.type === "done" && event.data) {
        result = {
          data: event.data,
          pageImages: Array.isArray(event.pageImages) ? event.pageImages : [],
          imageMeta: Array.isArray(event.imageMeta) ? event.imageMeta : [],
          draftExamId: event.draftExamId ?? null,
          draftCode: event.draftCode ?? "",
        };
      } else if (event.type === "error") {
        const list = [event.error || "Gagal memproses file."];
        if (Array.isArray(event.details)) list.push(...event.details);
        streamErrors = list;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    }

    if (buffer.trim()) handleLine(buffer);

    if (streamErrors) throw streamErrors;
    if (!result) {
      throw ["Koneksi terputus sebelum proses selesai. Coba ulangi unggahan."];
    }
    return result;
  }

  async function handleAutoExtract() {
    if (uploadItems.length === 0) {
      setParseErrors([
        "Pilih minimal 1 file PDF, foto lembar soal, atau Excel terlebih dahulu.",
      ]);
      return;
    }

    setExtracting(true);
    setProgressPercent(2);
    setProgressMessage("Memeriksa jumlah halaman dokumen...");
    setParseErrors([]);

    try {
      // 1. Cek apakah ada PDF lembar soal yang perlu dipecah per 15 halaman
      const soalItems = uploadItems.filter((i) => i.role === "soal");
      const kunciItems = uploadItems.filter((i) => i.role === "kunci");

      const expandedSoal: {
        file: File;
        role: "soal";
        label: string;
        wasSplit: boolean;
      }[] = [];

      for (const item of soalItems) {
        const chunks = await splitPdfIfNeeded(item.file, MAX_PAGES_PER_BATCH);
        for (const chunk of chunks) {
          expandedSoal.push({
            file: chunk.file,
            role: "soal",
            label:
              chunk.totalParts > 1
                ? `hal. ${chunk.startPage}–${chunk.endPage}`
                : item.file.name,
            wasSplit: chunk.totalParts > 1,
          });
        }
      }

      const needsMultiBatch = expandedSoal.some((c) => c.wasSplit);
      const batches: ExtractBatch[] = needsMultiBatch
        ? expandedSoal.map((chunk, idx) => ({
            label: `Bagian ${idx + 1}/${expandedSoal.length} (${chunk.label})`,
            items: [
              { file: chunk.file, role: "soal" },
              ...kunciItems.map((k) => ({ file: k.file, role: k.role })),
            ],
          }))
        : [
            {
              label: "",
              items: uploadItems.map((i) => ({ file: i.file, role: i.role })),
            },
          ];

      // 2. Jalankan ekstraksi berurutan per batch
      const results: BatchResult[] = [];
      const totalBatches = batches.length;

      for (let i = 0; i < totalBatches; i++) {
        const batch = batches[i];
        const prefix = totalBatches > 1 ? `[${batch.label}] ` : "";
        setProgressMessage(`${prefix}Mengunggah ke server...`);

        const batchResult = await runSingleBatch(
          batch,
          totalBatches === 1, // Hanya buat draft DB otomatis jika 1 batch
          (batchPct, msg) => {
            const overall = Math.round(
              ((i + batchPct / 100) / totalBatches) * 100
            );
            setProgressPercent(Math.max(2, Math.min(99, overall)));
            setProgressMessage(`${prefix}${msg}`);
          }
        );

        results.push(batchResult);

        if (i < totalBatches - 1) {
          setProgressMessage(`Jeda aman 4 detik sebelum bagian ${i + 2}/${totalBatches}...`);
          await new Promise((resolve) => setTimeout(resolve, 4000));
        }
      }

      

      // 3. Gabungkan seluruh hasil batch menjadi 1 paket utuh di Editor
      const first = results[0];
      const mergedDraft: ExamImportPayload =
        results.length === 1
          ? first.data
          : {
              ...first.data,
              questions: results.flatMap((r) => r.data.questions),
            };

      setProgressPercent(100);
      setDraft(mergedDraft);
      setDraftExamId(results.length === 1 ? first.draftExamId : null);
      setDraftCode(results.length === 1 ? first.draftCode : "");
      setPageImages(results.flatMap((r) => r.pageImages));
      setImageMeta(results.flatMap((r) => r.imageMeta));
    } catch (err) {
      if (Array.isArray(err)) {
        setParseErrors(err.map(String));
      } else {
        setParseErrors([
          err instanceof Error
            ? err.message
            : "Gagal terhubung ke server saat memproses file.",
        ]);
      }
    } finally {
      setExtracting(false);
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

  return (
    <main className="min-h-screen bg-slate-100 pb-16">
      <header className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-bold text-lg">Buat Paket Soal CBT</h1>
          <p className="text-xs text-slate-300">
            Satu wadah untuk unggah PDF, rangkaian foto lembar soal, atau Excel
            menjadi paket CBT siap dibagikan.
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
            <div className="flex items-center justify-between border-b border-slate-200 flex-wrap gap-2">
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={extracting}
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
                  disabled={extracting}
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

              <a
                href="/api/admin/template-excel"
                className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 px-3 py-1.5 text-xs font-semibold"
              >
                ↓ Download Template Excel (Instan, 0 Token AI)
              </a>
            </div>

            {mode === "auto" ? (
              <div className="space-y-4">
                <label
                  className={`block border-2 border-dashed rounded-xl p-8 text-center transition bg-slate-50 ${
                    extracting
                      ? "border-slate-200 opacity-60 cursor-not-allowed"
                      : "border-slate-300 hover:border-blue-500 cursor-pointer"
                  }`}
                >
                  <input
                    type="file"
                    multiple
                    disabled={extracting}
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.csv,application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      handleAddFiles(e.target.files);
                      e.target.value = "";
                    }}
                    className="hidden"
                  />
                  <p className="font-semibold text-slate-800">
                    Klik untuk memilih PDF, beberapa foto lembar soal, atau file
                    Excel
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Mendukung PDF (otomatis dipecah per 15 halaman jika tebal),
                    JPG, PNG, WebP, XLSX, dan CSV. Bisa menggabungkan banyak
                    foto atau lampiran kunci jawaban sekaligus.
                  </p>
                </label>

                {/* DAFTAR FILE + PENGATUR URUTAN & PERAN */}
                {uploadItems.length > 0 && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        Urutan File ({uploadItems.length} file) — geser naik/turun
                        jika urutan halaman foto belum sesuai:
                      </span>
                      <button
                        type="button"
                        disabled={extracting}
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
                              ({(item.file.size / 1024 / 1024).toFixed(2)} MB)
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={extracting}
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
                              disabled={extracting || idx === 0}
                              onClick={() => moveFile(idx, -1)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={
                                extracting || idx === uploadItems.length - 1
                              }
                              onClick={() => moveFile(idx, 1)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              disabled={extracting}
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
                      disabled={extracting}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Contoh: Tryout IPAS Kelas 6 SD, durasi 60 menit, KKM 75"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-100"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={extracting}
                      checked={autoCrop}
                      onChange={(e) => setAutoCrop(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong className="text-slate-900">
                        Potong gambar otomatis (AI)
                      </strong>
                      <span className="block text-[11px] text-slate-500">
                        Matikan untuk mode hemat token (hanya 1 panggilan AI per
                        bagian PDF, gambar dipotong manual 1-klik di editor).
                      </span>
                    </span>
                  </label>
                </div>

                <button
                  type="button"
                  disabled={extracting || uploadItems.length === 0}
                  onClick={handleAutoExtract}
                  className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold px-6 py-2.5 text-sm cursor-pointer"
                >
                  {extracting
                    ? `Memproses... (${progressPercent}%)`
                    : "Proses & Ekstrak Soal Otomatis →"}
                </button>

                {extracting && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                      <span className="text-slate-700 flex items-center gap-2">
                        <span className="inline-block h-2 w-2 rounded-full bg-blue-600 animate-pulse" />
                        {progressMessage || "Memulai ekstraksi..."}
                      </span>
                      <span className="text-blue-700 font-mono shrink-0">
                        {progressPercent}%
                      </span>
                    </div>

                    <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 rounded-full transition-all duration-300 ease-out"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 pt-1">
                      {EXTRACT_STAGES.map((stage, i) => {
                        const isDone = progressPercent >= stage.done;
                        const isActive =
                          progressPercent >= stage.min && !isDone;
                        return (
                          <div
                            key={stage.label}
                            className={`rounded-md px-2 py-1 text-[11px] font-medium text-center border transition ${
                              isDone
                                ? "bg-green-50 border-green-200 text-green-700"
                                : isActive
                                  ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                                  : "bg-white border-slate-200 text-slate-400"
                            }`}
                          >
                            {i + 1}. {stage.label}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-xs text-slate-500">
                  Gunakan tab ini jika ingin menempel langsung output JSON dari{" "}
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
              setProgressPercent(0);
              setProgressMessage("");
            }}
          />
        )}
      </div>
    </main>
  );
}