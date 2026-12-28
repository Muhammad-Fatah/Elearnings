"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type {
  ExamImportPayload,
  QuestionInput,
  QuestionType,
} from "@/lib/exam-schema";
import { getQuestionImages, OPTION_LETTERS } from "@/lib/question-utils";
import { formatDisplayAnswerKey } from "@/lib/answer-key-utils";
import { compressImageIfNeeded } from "@/lib/client-image-compress";
import ImageCropModal from "@/components/admin/ImageCropModal";
import AiAppendQuestionsModal from "@/components/admin/AiAppendQuestionsModal";
import QuestionContent from "@/components/QuestionContent";

export type ImageMetaPart = { page: number; box: number[] };
export type ImageMetaItem = {
  page: number;
  box: number[];
  parts?: ImageMetaPart[];
};

type CropTarget = {
  qIdx: number;
  imgIdx: number | null; // null = tambah gambar baru, angka = ganti gambar ke-imgIdx
};

interface Props {
  examId?: string | null;
  initialCode?: string;
  initialStatus?: "DRAFT" | "PUBLISHED" | "CLOSED";
  initialDraft: ExamImportPayload;
  initialPageImages?: string[];
  initialImageMeta?: ImageMetaItem[];
  onResetUpload?: () => void;
}

const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  SINGLE_CHOICE: "PG Tunggal",
  MULTIPLE_CHOICE: "PG Kompleks (>1 Benar)",
  TRUE_FALSE: "Benar / Salah",
};

function normalizeDraftQuestions(draft: ExamImportPayload): ExamImportPayload {
  return {
    ...draft,
    questions: draft.questions.map((q) => {
      const urls = getQuestionImages(q);
      return {
        ...q,
        imageUrl: urls[0] ?? null,
        imageUrls: urls,
      };
    }),
  };
}

export default function ExamEditor({
  examId = null,
  initialCode = "",
  initialStatus = "DRAFT",
  initialDraft,
  initialPageImages = [],
  initialImageMeta = [],
  onResetUpload,
}: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState<ExamImportPayload>(() =>
    normalizeDraftQuestions(initialDraft)
  );
  const [currentExamId, setCurrentExamId] = useState<string | null>(examId);
  const [customCode, setCustomCode] = useState(initialCode);
  const [status, setStatus] = useState<"DRAFT" | "PUBLISHED" | "CLOSED">(
    initialStatus
  );
  const [pageImages, setPageImages] = useState<string[]>(initialPageImages);
  const [imageMeta, setImageMeta] = useState<ImageMetaItem[]>(
    initialImageMeta.length === initialDraft.questions.length
      ? initialImageMeta
      : initialDraft.questions.map(() => ({ page: 0, box: [], parts: [] }))
  );

  const [previewMap, setPreviewMap] = useState<Record<number, boolean>>({});
  const [showPreviewKey, setShowPreviewKey] = useState(false);
  const [questionFilter, setQuestionFilter] = useState<"all" | "needs_image">(
    "all"
  );
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [cropTarget, setCropTarget] = useState<CropTarget | null>(null);
  const [saving, setSaving] = useState<"DRAFT" | "PUBLISHED" | null>(null);
  const [saveMessage, setSaveMessage] = useState("");
  const [saveError, setSaveError] = useState("");

  // Peringatan sebelum keluar jika ada perubahan yang belum disimpan
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedChanges]);

  // Modal Tambah Soal dari File & AI
  const [showAppendModal, setShowAppendModal] = useState(false);
  const [showAiAppendModal, setShowAiAppendModal] = useState(false);
  const [appendFiles, setAppendFiles] = useState<
    Array<{ file: File; role: "soal" | "kunci" }>
  >([]);
  const [appendAutoCrop, setAppendAutoCrop] = useState(true);
  const [appending, setAppending] = useState(false);
  const [appendProgress, setAppendProgress] = useState(0);
  const [appendMessage, setAppendMessage] = useState("");
  const [appendError, setAppendError] = useState("");

  function updateMeta<K extends keyof ExamImportPayload["meta"]>(
    key: K,
    value: ExamImportPayload["meta"][K]
  ) {
    setHasUnsavedChanges(true);
    setDraft((prev) => ({ ...prev, meta: { ...prev.meta, [key]: value } }));
  }

  function updateQuestion(index: number, patch: Partial<QuestionInput>) {
    setHasUnsavedChanges(true);
    setDraft((prev) => {
      const next = [...prev.questions];
      next[index] = { ...next[index], ...patch };
      return { ...prev, questions: next };
    });
  }

  function changeQuestionType(qIndex: number, nextType: QuestionType) {
    const q = draft.questions[qIndex];
    const optLen = q.options.length;

    if (nextType === "SINGLE_CHOICE") {
      const nextIdx =
        q.answerIndices.length > 0
          ? Math.min(optLen - 1, q.answerIndices[0])
          : Math.min(optLen - 1, q.answerIndex);
      updateQuestion(qIndex, {
        questionType: "SINGLE_CHOICE",
        answerIndex: Math.max(0, nextIdx),
        answerIndices: [],
        trueFalseAnswers: [],
      });
    } else if (nextType === "MULTIPLE_CHOICE") {
      const existing = q.answerIndices.filter((i) => i >= 0 && i < optLen);
      const nextIndices =
        existing.length > 0
          ? existing
          : [Math.max(0, Math.min(optLen - 1, q.answerIndex))];
      updateQuestion(qIndex, {
        questionType: "MULTIPLE_CHOICE",
        answerIndex: nextIndices[0],
        answerIndices: nextIndices,
        trueFalseAnswers: [],
      });
    } else {
      const nextTf = Array.from({ length: optLen }, (_, i) =>
        typeof q.trueFalseAnswers[i] === "boolean" ? q.trueFalseAnswers[i] : true
      );
      updateQuestion(qIndex, {
        questionType: "TRUE_FALSE",
        answerIndex: 0,
        answerIndices: [],
        trueFalseAnswers: nextTf,
      });
    }
  }

  function toggleMultiAnswer(qIndex: number, optIndex: number) {
    const q = draft.questions[qIndex];
    const current = new Set(q.answerIndices);
    if (current.has(optIndex)) {
      if (current.size <= 1) return; // Minimal 1 jawaban benar
      current.delete(optIndex);
    } else {
      current.add(optIndex);
    }
    const nextIndices = Array.from(current).sort((a, b) => a - b);
    updateQuestion(qIndex, {
      answerIndices: nextIndices,
      answerIndex: nextIndices[0] ?? 0,
    });
  }

  function setTrueFalseRow(qIndex: number, optIndex: number, val: boolean) {
    const q = draft.questions[qIndex];
    const nextTf = Array.from({ length: q.options.length }, (_, i) =>
      i === optIndex ? val : Boolean(q.trueFalseAnswers[i])
    );
    updateQuestion(qIndex, { trueFalseAnswers: nextTf });
  }

  function updateOption(qIndex: number, optIndex: number, value: string) {
    const nextOpts = [...draft.questions[qIndex].options];
    nextOpts[optIndex] = value;
    updateQuestion(qIndex, { options: nextOpts });
  }

  function addOption(qIndex: number) {
    const curr = draft.questions[qIndex];
    const maxOpts = curr.questionType === "SINGLE_CHOICE" ? 5 : 8;
    if (curr.options.length >= maxOpts) return;

    const patch: Partial<QuestionInput> = {
      options: [...curr.options, ""],
    };
    if (curr.questionType === "TRUE_FALSE") {
      patch.trueFalseAnswers = [...curr.trueFalseAnswers, true];
    }
    updateQuestion(qIndex, patch);
  }

  function removeOption(qIndex: number, optIndex: number) {
    const curr = draft.questions[qIndex];
    const minOpts = curr.questionType === "TRUE_FALSE" ? 1 : 2;
    if (curr.options.length <= minOpts) return;

    const nextOpts = curr.options.filter((_, i) => i !== optIndex);
    const patch: Partial<QuestionInput> = { options: nextOpts };

    if (curr.questionType === "SINGLE_CHOICE") {
      if (optIndex < curr.answerIndex) {
        patch.answerIndex = curr.answerIndex - 1;
      } else if (optIndex === curr.answerIndex) {
        patch.answerIndex = Math.min(curr.answerIndex, nextOpts.length - 1);
      }
    } else if (curr.questionType === "MULTIPLE_CHOICE") {
      const remapped = curr.answerIndices
        .filter((i) => i !== optIndex)
        .map((i) => (i > optIndex ? i - 1 : i));
      const finalIndices = remapped.length > 0 ? remapped : [0];
      patch.answerIndices = finalIndices;
      patch.answerIndex = finalIndices[0];
    } else {
      patch.trueFalseAnswers = curr.trueFalseAnswers.filter(
        (_, i) => i !== optIndex
      );
    }
    updateQuestion(qIndex, patch);
  }

  function setQuestionImages(qIndex: number, nextUrls: string[]) {
    updateQuestion(qIndex, {
      imageUrls: nextUrls,
      imageUrl: nextUrls[0] ?? null,
      needsImage: nextUrls.length === 0 ? draft.questions[qIndex].needsImage : false,
    });
  }

  function removeImageAt(qIndex: number, imgIdx: number) {
    const urls = getQuestionImages(draft.questions[qIndex]);
    const nextUrls = urls.filter((_, i) => i !== imgIdx);
    setQuestionImages(qIndex, nextUrls);
  }

  function addManualQuestion() {
    setHasUnsavedChanges(true);
    setDraft((prev) => ({
      ...prev,
      questions: [
        ...prev.questions,
        {
          questionType: "SINGLE_CHOICE",
          topic: prev.meta.subject || "Umum",
          text: "",
          options: ["", "", "", ""],
          answerIndex: 0,
          answerIndices: [],
          trueFalseAnswers: [],
          explanation: "",
          needsImage: false,
          imageHint: "",
          imageUrl: null,
          imageUrls: [],
        },
      ],
    }));
    setImageMeta((prev) => [...prev, { page: 0, box: [], parts: [] }]);
  }

  function moveQuestion(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= draft.questions.length) return;

    setHasUnsavedChanges(true);
    setDraft((prev) => {
      const next = [...prev.questions];
      [next[index], next[target]] = [next[target], next[index]];
      return { ...prev, questions: next };
    });

    setImageMeta((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

    setPreviewMap((prev) => {
      const next = { ...prev };
      const temp = Boolean(next[index]);
      next[index] = Boolean(next[target]);
      next[target] = temp;
      return next;
    });
  }

  function deleteQuestion(index: number) {
    if (draft.questions.length <= 1) return;
    setHasUnsavedChanges(true);
    setDraft((prev) => ({
      ...prev,
      questions: prev.questions.filter((_, i) => i !== index),
    }));
    setImageMeta((prev) => prev.filter((_, i) => i !== index));
    setPreviewMap((prev) => {
      const next: Record<number, boolean> = {};
      for (const [k, v] of Object.entries(prev)) {
        const num = Number(k);
        if (num < index) next[num] = v;
        else if (num > index) next[num - 1] = v;
      }
      return next;
    });
  }

  async function handleSave(targetStatus: "DRAFT" | "PUBLISHED") {
    setSaving(targetStatus);
    setSaveError("");
    setSaveMessage("");

    try {
      const endpoint = currentExamId
        ? `/api/admin/exams/${currentExamId}`
        : "/api/admin/exams";
      const method = currentExamId ? "PUT" : "POST";

      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...draft,
          code: customCode,
          status: targetStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detailText = Array.isArray(data.details)
          ? ` (${data.details.slice(0, 2).join("; ")})`
          : "";
        setSaveError(
          (data.error || "Gagal menyimpan paket ujian.") + detailText
        );
        return;
      }

      if (data.id) setCurrentExamId(data.id);
      if (data.code) setCustomCode(data.code);
      if (Array.isArray(data.questions)) {
        const savedIds = data.questions as Array<{ id: string; order: number }>;
        setDraft((prev) => ({
          ...prev,
          questions: prev.questions.map((q, idx) => ({
            ...q,
            id: savedIds[idx]?.id ?? q.id,
          })),
        }));
      }
      setStatus(targetStatus);
      setHasUnsavedChanges(false);

      if (targetStatus === "PUBLISHED") {
        router.push(
          `/admin?published=${encodeURIComponent(data.code || customCode)}`
        );
        router.refresh();
      } else {
        setSaveMessage(
          `Draf berhasil disimpan (Kode: ${data.code || customCode}). Aman untuk ditutup atau dilanjutkan nanti.`
        );
      }
    } catch {
      setSaveError("Gagal terhubung ke server.");
    } finally {
      setSaving(null);
    }
  }

  async function handleAppendFromFiles() {
    if (appendFiles.length === 0) {
      setAppendError("Pilih minimal 1 file PDF, foto, atau Excel.");
      return;
    }

    setAppending(true);
    setAppendProgress(4);
    setAppendMessage("Menyiapkan & mengunggah file tambahan ke server...");
    setAppendError("");

    const mergeIncomingResult = (incoming: {
      data: ExamImportPayload;
      pageImages?: string[];
      imageMeta?: ImageMetaItem[];
    }) => {
      const pageOffset = pageImages.length;
      const newPages = Array.isArray(incoming.pageImages)
        ? incoming.pageImages
        : [];
      const normalizedIncoming = normalizeDraftQuestions(incoming.data);
      const newMeta =
        Array.isArray(incoming.imageMeta) &&
        incoming.imageMeta.length === normalizedIncoming.questions.length
          ? incoming.imageMeta.map((m) => ({
              page: m.page > 0 ? m.page + pageOffset : 0,
              box: m.box,
              parts: (m.parts ?? []).map((p) => ({
                page: p.page > 0 ? p.page + pageOffset : 0,
                box: p.box,
              })),
            }))
          : normalizedIncoming.questions.map(() => ({
              page: 0,
              box: [],
              parts: [],
            }));

      setDraft((prev) => ({
        ...prev,
        questions: [...prev.questions, ...normalizedIncoming.questions],
      }));
      setHasUnsavedChanges(true);
      setPageImages((prev) => [...prev, ...newPages]);
      setImageMeta((prev) => [...prev, ...newMeta]);
      setShowAppendModal(false);
      setAppendFiles([]);
      setSaveMessage(
        `${normalizedIncoming.questions.length} soal tambahan berhasil digabungkan. Jangan lupa klik Simpan Draf atau Terbitkan.`
      );
    };

    try {
      const formData = new FormData();
      for (const item of appendFiles) {
        const prepared = await compressImageIfNeeded(item.file);
        formData.append("files", prepared);
      }
      formData.append(
        "fileRoles",
        JSON.stringify(appendFiles.map((item) => item.role))
      );
      formData.append("autoCrop", String(appendAutoCrop));
      formData.append("mode", "APPEND_ONLY");

      const res = await fetch("/api/admin/import-jobs", {
        method: "POST",
        body: formData,
      });

      const initData = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAppendError(initData.error || "Gagal memproses file tambahan.");
        return;
      }

      if (initData.instant && initData.data) {
        mergeIncomingResult({
          data: initData.data as ExamImportPayload,
          pageImages: initData.pageImages,
          imageMeta: initData.imageMeta,
        });
        return;
      }

      const jobId = String(initData.jobId ?? "");
      if (!jobId) {
        setAppendError("Server tidak mengembalikan ID antrean impor.");
        return;
      }

      // Poll status job background setiap 2,5 detik (bebas timeout Cloudflare)
      while (true) {
        await new Promise((r) => setTimeout(r, 2500));

        const pollRes = await fetch(
          `/api/admin/import-jobs/${encodeURIComponent(jobId)}`,
          { cache: "no-store" }
        );
        const snap = await pollRes.json().catch(() => ({}));
        if (!pollRes.ok) {
          setAppendError(snap.error || "Gagal memeriksa status impor.");
          return;
        }

        setAppendProgress(Math.max(5, Math.min(100, Number(snap.percent ?? 5))));
        setAppendMessage(snap.progressMessage || "Memproses di server...");

        if (snap.status === "COMPLETED" && snap.result) {
          mergeIncomingResult(snap.result);
          return;
        }

        if (snap.status === "PARTIAL_FAILED" && snap.completedChunks > 0) {
          const finRes = await fetch(
            `/api/admin/import-jobs/${encodeURIComponent(jobId)}/finalize`,
            { method: "POST" }
          );
          const finData = await finRes.json().catch(() => ({}));
          if (finRes.ok && finData.result) {
            mergeIncomingResult(finData.result);
            return;
          }
          setAppendError(
            snap.errorMessage || "Sebagian halaman gagal diproses."
          );
          return;
        }

        if (snap.status === "FAILED" || snap.status === "CANCELLED") {
          setAppendError(snap.errorMessage || "Gagal mengekstrak file tambahan.");
          return;
        }
      }
    } catch {
      setAppendError("Gagal terhubung ke server.");
    } finally {
      setAppending(false);
    }
  }

  const pendingImagesCount = draft.questions.filter(
    (q) => q.needsImage && getQuestionImages(q).length === 0
  ).length;

  const activeCropMeta =
    cropTarget !== null ? imageMeta[cropTarget.qIdx] : undefined;
  const activeCropPart =
    cropTarget !== null && cropTarget.imgIdx !== null
      ? activeCropMeta?.parts?.[cropTarget.imgIdx]
      : undefined;

  return (
    <div className="space-y-6">
      {/* STICKY TOOLBAR NAVIGASI & SIMPAN CEPAT */}
      <div className="sticky top-2 z-20 bg-white/95 backdrop-blur border border-slate-200 rounded-xl px-4 py-2.5 shadow-sm flex items-center justify-between flex-wrap gap-2.5">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="font-bold text-slate-800">
            {draft.questions.length} Soal
          </span>
          {hasUnsavedChanges ? (
            <span className="rounded-full bg-amber-100 text-amber-900 px-2.5 py-0.5 font-semibold">
              • Belum disimpan
            </span>
          ) : (
            <span className="rounded-full bg-slate-100 text-slate-600 px-2.5 py-0.5 font-medium">
              Tersimpan
            </span>
          )}

          {pendingImagesCount > 0 && (
            <div className="flex rounded-lg border border-slate-300 overflow-hidden">
              <button
                type="button"
                onClick={() => setQuestionFilter("all")}
                className={`px-2.5 py-1 font-semibold cursor-pointer ${
                  questionFilter === "all"
                    ? "bg-slate-900 text-white"
                    : "bg-white text-slate-600"
                }`}
              >
                Semua
              </button>
              <button
                type="button"
                onClick={() => setQuestionFilter("needs_image")}
                className={`px-2.5 py-1 font-semibold cursor-pointer ${
                  questionFilter === "needs_image"
                    ? "bg-amber-600 text-white"
                    : "bg-white text-amber-800"
                }`}
              >
                Butuh Gambar ({pendingImagesCount})
              </button>
            </div>
          )}

          <select
            aria-label="Lompat ke nomor soal"
            value=""
            onChange={(e) => {
              const targetIdx = e.target.value;
              if (!targetIdx) return;
              setQuestionFilter("all");
              setTimeout(() => {
                document
                  .getElementById(`question-card-${targetIdx}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "start" });
              }, 30);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
          >
            <option value="">Lompat ke soal...</option>
            {draft.questions.map((_, i) => (
              <option key={i} value={String(i)}>
                Soal No. {i + 1}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving !== null}
            onClick={() => handleSave("DRAFT")}
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            {saving === "DRAFT" ? "Menyimpan..." : "Simpan Draf"}
          </button>
          <button
            type="button"
            disabled={saving !== null}
            onClick={() => handleSave("PUBLISHED")}
            className="rounded-lg bg-green-600 hover:bg-green-700 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {saving === "PUBLISHED"
              ? "Memproses..."
              : status === "PUBLISHED"
                ? "Simpan Perubahan"
                : "Terbitkan Paket Ujian"}
          </button>
        </div>
      </div>

      {/* PENGATURAN PAKET */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="font-bold text-slate-900">
              Editor Paket Ujian ({draft.questions.length} Soal)
            </h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                status === "PUBLISHED"
                  ? "bg-green-100 text-green-800"
                  : status === "CLOSED"
                    ? "bg-slate-200 text-slate-700"
                    : "bg-amber-100 text-amber-800"
              }`}
            >
              {status === "PUBLISHED"
                ? "Aktif / Terbit"
                : status === "CLOSED"
                  ? "Ditutup"
                  : "Draf"}
            </span>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            {onResetUpload && (
              <button
                type="button"
                onClick={onResetUpload}
                className="text-xs text-slate-600 hover:underline cursor-pointer"
              >
                Buat Paket Baru Lain
              </button>
            )}
          </div>
        </div>

        {saveMessage && (
          <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-2.5 text-xs text-green-800 font-medium">
            {saveMessage}
          </div>
        )}

        {saveError && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
            {saveError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Judul Ujian
            </label>
            <input
              type="text"
              value={draft.meta.title}
              onChange={(e) => updateMeta("title", e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Kode Ruang
            </label>
            <input
              type="text"
              value={customCode}
              onChange={(e) => {
                setHasUnsavedChanges(true);
                setCustomCode(e.target.value.toUpperCase());
              }}
              placeholder="Kosong = otomatis"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase text-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Mata Pelajaran
            </label>
            <input
              type="text"
              value={draft.meta.subject}
              onChange={(e) => updateMeta("subject", e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Tingkat / Kelas
            </label>
            <input
              type="text"
              value={draft.meta.level}
              onChange={(e) => updateMeta("level", e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Durasi (Menit)
              </label>
              <input
                type="number"
                min={1}
                max={300}
                value={
                  draft.meta.durationMinutes === 0
                    ? ""
                    : draft.meta.durationMinutes
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "") {
                    updateMeta("durationMinutes", 0);
                    return;
                  }
                  const n = Number(val);
                  if (Number.isFinite(n)) {
                    updateMeta(
                      "durationMinutes",
                      Math.max(0, Math.min(300, Math.round(n)))
                    );
                  }
                }}
                onBlur={() => {
                  if (draft.meta.durationMinutes < 1) {
                    updateMeta("durationMinutes", 60);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                KKM
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={draft.meta.passingGrade}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "") {
                    updateMeta("passingGrade", 0);
                    return;
                  }
                  const n = Number(val);
                  if (Number.isFinite(n)) {
                    updateMeta(
                      "passingGrade",
                      Math.max(0, Math.min(100, Math.round(n)))
                    );
                  }
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* MODE LATIHAN VS UJIAN & OPSI */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-600">Mode:</span>
            <button
              type="button"
              onClick={() => updateMeta("mode", "PRACTICE")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                draft.meta.mode === "PRACTICE"
                  ? "bg-blue-50 border-blue-500 text-blue-800"
                  : "bg-white border-slate-300 text-slate-600"
              }`}
            >
              Mode Latihan (Bisa Ulang)
            </button>
            <button
              type="button"
              onClick={() => updateMeta("mode", "EXAM")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                draft.meta.mode === "EXAM"
                  ? "bg-purple-50 border-purple-500 text-purple-800"
                  : "bg-white border-slate-300 text-slate-600"
              }`}
            >
              Mode Ujian (1x Kirim / Peserta)
            </button>
          </div>

          <div className="flex flex-wrap gap-5 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.meta.allowShuffle}
                onChange={(e) => updateMeta("allowShuffle", e.target.checked)}
              />
              Izinkan acak urutan soal
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.meta.showDiscussion}
                onChange={(e) => updateMeta("showDiscussion", e.target.checked)}
              />
              Tampilkan pembahasan setelah selesai
            </label>
          </div>
        </div>
      </section>

      {pendingImagesCount > 0 && (
        <div className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-sm text-amber-900">
          Ada <strong>{pendingImagesCount} soal</strong> yang gambarnya belum
          terpasang. Klik tombol <strong>+ Tambah Gambar</strong> pada kartu
          soal berwarna kuning di bawah.
        </div>
      )}

      {/* DAFTAR SOAL */}
      <div className="space-y-4">
        {draft.questions.map((q, idx) => {
          const images = getQuestionImages(q);
          const needsAttention = q.needsImage && images.length === 0;
          if (questionFilter === "needs_image" && !needsAttention) {
            return null;
          }
          const isPreview = Boolean(previewMap[idx]);

          return (
            <article
              key={idx}
              id={`question-card-${idx}`}
              className={`scroll-mt-20 rounded-xl border p-5 space-y-3 ${
                needsAttention
                  ? "bg-amber-50/70 border-amber-300"
                  : "bg-white border-slate-200"
              }`}
            >
              {/* HEADER KARTU SOAL */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="rounded bg-slate-900 text-white px-2.5 py-1 text-xs font-bold">
                    No. {idx + 1}
                  </span>

                  <select
                    value={q.questionType}
                    onChange={(e) =>
                      changeQuestionType(idx, e.target.value as QuestionType)
                    }
                    className={`rounded border px-2 py-1 text-xs font-semibold cursor-pointer ${
                      q.questionType === "MULTIPLE_CHOICE"
                        ? "border-purple-300 bg-purple-50 text-purple-800"
                        : q.questionType === "TRUE_FALSE"
                          ? "border-teal-300 bg-teal-50 text-teal-800"
                          : "border-slate-300 bg-slate-50 text-slate-800"
                    }`}
                  >
                    <option value="SINGLE_CHOICE">
                      {QUESTION_TYPE_LABELS.SINGLE_CHOICE}
                    </option>
                    <option value="MULTIPLE_CHOICE">
                      {QUESTION_TYPE_LABELS.MULTIPLE_CHOICE}
                    </option>
                    <option value="TRUE_FALSE">
                      {QUESTION_TYPE_LABELS.TRUE_FALSE}
                    </option>
                  </select>

                  <input
                    type="text"
                    value={q.topic}
                    onChange={(e) =>
                      updateQuestion(idx, { topic: e.target.value })
                    }
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                    placeholder="Topik"
                  />

                  <span
                    title="Kunci jawaban aktif yang akan digunakan saat penilaian"
                    className="rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 px-2.5 py-0.5 text-xs font-bold"
                  >
                    Kunci: {formatDisplayAnswerKey(q)}
                  </span>

                  {needsAttention && (
                    <span className="rounded-full bg-amber-200 text-amber-900 px-2.5 py-0.5 text-xs font-semibold">
                      Butuh Gambar{q.imageHint ? `: ${q.imageHint}` : ""}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewMap((prev) => ({
                        ...prev,
                        [idx]: !prev[idx],
                      }))
                    }
                    className="rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2.5 py-1 text-xs font-medium cursor-pointer"
                  >
                    {isPreview ? "Mode Edit" : "Pratinjau Siswa"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCropTarget({ qIdx: idx, imgIdx: null })}
                    className="rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-800 px-3 py-1 text-xs font-semibold cursor-pointer"
                  >
                    + Tambah Gambar
                  </button>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveQuestion(idx, -1)}
                    title="Pindah ke atas"
                    className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === draft.questions.length - 1}
                    onClick={() => moveQuestion(idx, 1)}
                    title="Pindah ke bawah"
                    className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={draft.questions.length <= 1}
                    onClick={() => deleteQuestion(idx)}
                    className="text-xs text-red-600 hover:underline px-1.5 cursor-pointer disabled:opacity-30"
                  >
                    Hapus
                  </button>
                </div>
              </div>

              {/* GALERI MULTI-GAMBAR */}
              {images.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {images.map((url, imgIdx) => (
                    <div
                      key={`${url}-${imgIdx}`}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-2 space-y-1.5"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt={`Ilustrasi soal ${idx + 1} bagian ${imgIdx + 1}`}
                        className="max-h-52 rounded border border-slate-200 bg-white"
                      />
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-500 font-medium">
                          Gambar {imgIdx + 1}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setCropTarget({ qIdx: idx, imgIdx })
                            }
                            className="text-blue-700 hover:underline font-semibold cursor-pointer"
                          >
                            Sesuaikan
                          </button>
                          <button
                            type="button"
                            onClick={() => removeImageAt(idx, imgIdx)}
                            className="text-red-600 hover:underline cursor-pointer"
                          >
                            Lepas
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* ISI SOAL: PRATINJAU ATAU EDIT */}
              {isPreview ? (
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 space-y-3 text-sm text-slate-900">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 text-xs">
                    <span className="font-semibold text-slate-500">
                      Pratinjau Tampilan Siswa
                    </span>
                    <label className="flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showPreviewKey}
                        onChange={(e) => setShowPreviewKey(e.target.checked)}
                      />
                      Tampilkan Kunci &amp; Pembahasan
                    </label>
                  </div>

                  <QuestionContent content={q.text} />

                  {q.questionType === "TRUE_FALSE" ? (
                    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
                      <table className="min-w-full border-collapse text-sm">
                        <thead className="bg-slate-100">
                          <tr>
                            <th className="border border-slate-300 px-3 py-2 text-left font-semibold">
                              Pernyataan
                            </th>
                            <th className="border border-slate-300 px-3 py-2 text-center font-semibold w-24">
                              Benar
                            </th>
                            <th className="border border-slate-300 px-3 py-2 text-center font-semibold w-24">
                              Salah
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {q.options.map((stmt, sIdx) => {
                            const isTrue = Boolean(q.trueFalseAnswers[sIdx]);
                            return (
                              <tr key={sIdx}>
                                <td className="border border-slate-300 px-3 py-2">
                                  <QuestionContent content={stmt} inline />
                                </td>
                                <td
                                  className={`border border-slate-300 px-3 py-2 text-center font-bold ${
                                    showPreviewKey && isTrue
                                      ? "bg-green-50 text-green-700"
                                      : "text-slate-300"
                                  }`}
                                >
                                  {showPreviewKey && isTrue ? "✓" : "○"}
                                </td>
                                <td
                                  className={`border border-slate-300 px-3 py-2 text-center font-bold ${
                                    showPreviewKey && !isTrue
                                      ? "bg-green-50 text-green-700"
                                      : "text-slate-300"
                                  }`}
                                >
                                  {showPreviewKey && !isTrue ? "✓" : "○"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="space-y-1.5 pt-1">
                      {q.questionType === "MULTIPLE_CHOICE" && (
                        <p className="text-xs font-semibold text-purple-700">
                          * Pilih semua jawaban yang benar (lebih dari satu)
                        </p>
                      )}
                      {q.options.map((opt, optIdx) => {
                        const isCorrect =
                          q.questionType === "MULTIPLE_CHOICE"
                            ? q.answerIndices.includes(optIdx)
                            : q.answerIndex === optIdx;
                        const highlight = showPreviewKey && isCorrect;
                        return (
                          <div
                            key={optIdx}
                            className={`rounded-lg border px-3 py-2 flex items-start gap-2 ${
                              highlight
                                ? "border-green-500 bg-green-50 font-medium"
                                : "border-slate-200 bg-white"
                            }`}
                          >
                            <span className="font-bold text-xs mt-0.5">
                              {q.questionType === "MULTIPLE_CHOICE"
                                ? highlight
                                  ? "☑"
                                  : "☐"
                                : `${OPTION_LETTERS[optIdx]}.`}
                            </span>
                            <QuestionContent content={opt} inline />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {showPreviewKey && q.explanation && (
                    <div className="rounded-lg bg-blue-50 border border-blue-200 p-3.5 space-y-1.5 text-xs text-blue-950">
                      <p className="font-bold text-blue-900">
                        Pembahasan Lengkap:
                      </p>
                      <QuestionContent content={q.explanation} />
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <textarea
                    rows={3}
                    value={q.text}
                    onChange={(e) =>
                      updateQuestion(idx, { text: e.target.value })
                    }
                    placeholder="Tulis teks soal di sini (mendukung rumus $LaTeX$ dan tabel Markdown)..."
                    className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900"
                  />

                  {/* OPSI / PERNYATAAN SESUAI TIPE SOAL */}
                  {q.questionType === "TRUE_FALSE" ? (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-teal-800">
                        Daftar Pernyataan &amp; Kunci (klik Benar atau Salah di
                        sebelah kanan):
                      </p>
                      {q.options.map((stmt, optIdx) => {
                        const isTrue = Boolean(q.trueFalseAnswers[optIdx]);
                        return (
                          <div
                            key={optIdx}
                            className="flex items-center gap-2 flex-wrap sm:flex-nowrap"
                          >
                            <span className="w-6 text-center text-xs font-bold text-slate-500">
                              {optIdx + 1}.
                            </span>
                            <input
                              type="text"
                              value={stmt}
                              onChange={(e) =>
                                updateOption(idx, optIdx, e.target.value)
                              }
                              placeholder={`Tulis pernyataan ke-${optIdx + 1}`}
                              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                            />
                            <div className="flex rounded-lg overflow-hidden border border-slate-300 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setTrueFalseRow(idx, optIdx, true)
                                }
                                className={`px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                                  isTrue
                                    ? "bg-green-600 text-white"
                                    : "bg-white text-slate-600 hover:bg-slate-50"
                                }`}
                              >
                                Benar
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setTrueFalseRow(idx, optIdx, false)
                                }
                                className={`px-2.5 py-1.5 text-xs font-semibold border-l border-slate-300 cursor-pointer ${
                                  !isTrue
                                    ? "bg-red-600 text-white"
                                    : "bg-white text-slate-600 hover:bg-slate-50"
                                }`}
                              >
                                Salah
                              </button>
                            </div>
                            {q.options.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeOption(idx, optIdx)}
                                title="Hapus pernyataan"
                                className="text-xs text-slate-400 hover:text-red-600 px-1 cursor-pointer"
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {q.options.length < 8 && (
                        <button
                          type="button"
                          onClick={() => addOption(idx)}
                          className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                        >
                          + Tambah Pernyataan
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {q.questionType === "MULTIPLE_CHOICE" && (
                        <p className="text-xs font-semibold text-purple-800">
                          Centang semua pilihan yang menjadi kunci jawaban benar
                          (bisa lebih dari 1):
                        </p>
                      )}
                      {q.options.map((opt, optIdx) => {
                        const isChecked =
                          q.questionType === "MULTIPLE_CHOICE"
                            ? q.answerIndices.includes(optIdx)
                            : q.answerIndex === optIdx;

                        return (
                          <div key={optIdx} className="flex items-center gap-2">
                            {q.questionType === "MULTIPLE_CHOICE" ? (
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleMultiAnswer(idx, optIdx)}
                                title="Centang jika pernyataan ini benar"
                                className="h-4 w-4 accent-green-600 cursor-pointer"
                              />
                            ) : (
                              <input
                                type="radio"
                                name={`answer-${idx}`}
                                checked={isChecked}
                                onChange={() =>
                                  updateQuestion(idx, { answerIndex: optIdx })
                                }
                                title="Tandai sebagai kunci jawaban"
                                className="cursor-pointer"
                              />
                            )}
                            <span className="w-6 text-center text-xs font-bold text-slate-700">
                              {OPTION_LETTERS[optIdx]}
                            </span>
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) =>
                                updateOption(idx, optIdx, e.target.value)
                              }
                              placeholder={`Isi pilihan ${OPTION_LETTERS[optIdx]}`}
                              className={`flex-1 rounded-lg border px-3 py-1.5 text-sm text-slate-900 ${
                                isChecked
                                  ? "border-green-500 bg-green-50"
                                  : "border-slate-300 bg-white"
                              }`}
                            />
                            {q.options.length > 2 && (
                              <button
                                type="button"
                                onClick={() => removeOption(idx, optIdx)}
                                title="Hapus opsi"
                                className="text-xs text-slate-400 hover:text-red-600 px-1 cursor-pointer"
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        );
                      })}

                      {q.options.length <
                        (q.questionType === "SINGLE_CHOICE" ? 5 : 8) && (
                        <button
                          type="button"
                          onClick={() => addOption(idx)}
                          className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          + Tambah Opsi {OPTION_LETTERS[q.options.length]}
                        </button>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Pembahasan Lengkap (mendukung baris baru, **tebal**, poin, tabel, &amp; $LaTeX$)
                    </label>
                    <textarea
                      rows={6}
                      value={q.explanation}
                      onChange={(e) =>
                        updateQuestion(idx, { explanation: e.target.value })
                      }
                      placeholder="Tulis konsep inti, analisis gambar/opsi satu per satu, dan kesimpulan..."
                      className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs leading-relaxed text-slate-800"
                    />
                  </div>
                </>
              )}
            </article>
          );
        })}
      </div>

      {/* BAR AKSI BAWAH */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={addManualQuestion}
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            + Tambah Soal Manual
          </button>
          <button
            type="button"
            onClick={() => {
              setAppendError("");
              setShowAppendModal(true);
            }}
            className="rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 px-3.5 py-2 text-xs font-semibold text-blue-800 cursor-pointer"
          >
            + Tambah Soal dari File (PDF/Foto/Excel)
          </button>
          <button
            type="button"
            onClick={() => setShowAiAppendModal(true)}
            className="rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-3.5 py-2 text-xs font-semibold text-indigo-800 cursor-pointer"
          >
            + Tambah Soal dengan AI
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving !== null}
            onClick={() => handleSave("DRAFT")}
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            {saving === "DRAFT" ? "Menyimpan..." : "Simpan Draf"}
          </button>
          <button
            type="button"
            disabled={saving !== null}
            onClick={() => handleSave("PUBLISHED")}
            className="rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-semibold px-6 py-2.5 text-sm cursor-pointer"
          >
            {saving === "PUBLISHED"
              ? "Menyimpan..."
              : status === "PUBLISHED"
                ? "Simpan Perubahan"
                : "Terbitkan Paket Ujian"}
          </button>
        </div>
      </div>

      {/* MODAL CROP / TAMBAH GAMBAR */}
      {cropTarget !== null && (
        <ImageCropModal
          hint={draft.questions[cropTarget.qIdx].imageHint}
          pageImages={pageImages}
          initialPage={activeCropPart?.page ?? activeCropMeta?.page ?? 0}
          initialBox={
            cropTarget.imgIdx !== null
              ? (activeCropPart?.box ?? activeCropMeta?.box ?? [])
              : []
          }
          onClose={() => setCropTarget(null)}
          onUploaded={(url) => {
            const existing = getQuestionImages(draft.questions[cropTarget.qIdx]);
            let nextUrls: string[];
            if (cropTarget.imgIdx === null) {
              nextUrls = [...existing, url];
            } else {
              nextUrls = [...existing];
              nextUrls[cropTarget.imgIdx] = url;
            }
            setQuestionImages(cropTarget.qIdx, nextUrls);
            setCropTarget(null);
          }}
        />
      )}

      {/* MODAL TAMBAH SOAL SUSULAN DARI FILE */}
      {showAppendModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">
                Tambah Soal Susulan dari File
              </h3>
              <button
                type="button"
                disabled={appending}
                onClick={() => setShowAppendModal(false)}
                className="text-sm text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Tutup
              </button>
            </div>

            <label className="block border-2 border-dashed border-slate-300 rounded-xl p-6 text-center bg-slate-50 hover:border-blue-500 cursor-pointer">
              <input
                type="file"
                multiple
                disabled={appending}
                accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.csv,application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []).map((f) => {
                    const lower = f.name.toLowerCase();
                    const isKey =
                      (/(?:^|[\s._-])(kunci|answer[\s._-]?key)(?:$|[\s._-])/.test(
                        lower
                      ) ||
                        lower.includes("kunci_jawaban") ||
                        lower.includes("kunci-jawaban")) &&
                      !/(?:^|[\s._-])soal(?:$|[\s._-])/.test(lower);
                    return {
                      file: f,
                      role: (isKey ? "kunci" : "soal") as "soal" | "kunci",
                    };
                  });
                  setAppendFiles(picked);
                  setAppendError("");
                  e.target.value = "";
                }}
                className="hidden"
              />
              <p className="text-sm font-semibold text-slate-800">
                Pilih file PDF, foto lembar soal, atau Excel
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Soal baru akan digabungkan di akhir daftar soal saat ini. Bisa
                disertai file Kunci Jawaban.
              </p>
            </label>

            {appendFiles.length > 0 && (
              <ul className="text-xs text-slate-700 space-y-1.5 max-h-36 overflow-y-auto">
                {appendFiles.map((item, i) => (
                  <li
                    key={i}
                    className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                  >
                    <span className="truncate">{item.file.name}</span>
                    <button
                      type="button"
                      disabled={appending}
                      onClick={() =>
                        setAppendFiles((prev) =>
                          prev.map((x, idx) =>
                            idx === i
                              ? {
                                  ...x,
                                  role: x.role === "soal" ? "kunci" : "soal",
                                }
                              : x
                          )
                        )
                      }
                      className={`shrink-0 rounded-full px-2 py-0.5 font-semibold cursor-pointer ${
                        item.role === "kunci"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-blue-100 text-blue-800"
                      }`}
                    >
                      {item.role === "kunci" ? "Kunci Jawaban" : "Lembar Soal"}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={appending}
                checked={appendAutoCrop}
                onChange={(e) => setAppendAutoCrop(e.target.checked)}
              />
              Potong gambar otomatis oleh AI (matikan untuk hemat token)
            </label>

            {appending && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-700">
                  <span>{appendMessage}</span>
                  <span className="font-mono font-semibold">
                    {appendProgress}%
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${appendProgress}%` }}
                  />
                </div>
              </div>
            )}

            {appendError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {appendError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={appending}
                onClick={() => setShowAppendModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={appending || appendFiles.length === 0}
                onClick={handleAppendFromFiles}
                className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {appending ? "Memproses..." : "Ekstrak & Gabungkan"}
              </button>
            </div>
          </div>
        </div>
      )}
      <AiAppendQuestionsModal
        open={showAiAppendModal}
        onClose={() => setShowAiAppendModal(false)}
        meta={draft.meta}
        existingQuestions={draft.questions}
        onAppendQuestions={(newQuestions) => {
          setHasUnsavedChanges(true);
          setDraft((prev) => ({
            ...prev,
            questions: [...prev.questions, ...newQuestions],
          }));
          setImageMeta((prev) => [
            ...prev,
            ...newQuestions.map(() => ({ page: 0, box: [], parts: [] })),
          ]);
          setSaveMessage(
            `${newQuestions.length} soal baru dari AI berhasil digabungkan. Jangan lupa klik Simpan Draf / Publikasikan.`
          );
        }}
      />
    </div>
  );
}
