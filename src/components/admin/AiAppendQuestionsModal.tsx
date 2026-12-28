"use client";

import { useRef, useState, type FormEvent } from "react";
import type {
  ExamImportPayload,
  QuestionInput,
  QuestionType,
} from "@/lib/exam-schema";

interface Props {
  open: boolean;
  onClose: () => void;
  meta: ExamImportPayload["meta"];
  existingQuestions: QuestionInput[];
  onAppendQuestions: (newQuestions: QuestionInput[]) => void;
}

export default function AiAppendQuestionsModal({
  open,
  onClose,
  meta,
  existingQuestions,
  onAppendQuestions,
}: Props) {
  const [useExistingAsRef, setUseExistingAsRef] = useState(
    existingQuestions.length > 0
  );
  const [referenceMode, setReferenceMode] = useState<
    "SIMILAR_VARIATION" | "DEEPEN_TOPICS"
  >("SIMILAR_VARIATION");
  const [count, setCount] = useState(5);
  const [difficulty, setDifficulty] = useState<
    "MIXED" | "EASY" | "MEDIUM" | "HARD"
  >("MIXED");
  const [optionCount, setOptionCount] = useState<4 | 5>(5);
  const [selectedTypes, setSelectedTypes] = useState<QuestionType[]>([
    "SINGLE_CHOICE",
  ]);
  const [topicFocus, setTopicFocus] = useState("");
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;

  function toggleType(t: QuestionType) {
    setSelectedTypes((prev) => {
      if (prev.includes(t)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== t);
      }
      return [...prev, t];
    });
  }

  function handleClose() {
    if (generating) {
      abortRef.current?.abort();
      abortRef.current = null;
      setGenerating(false);
    }
    setError("");
    onClose();
  }

  async function handleGenerate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");

    const canUseRef = useExistingAsRef && existingQuestions.length > 0;
    if (!canUseRef && !topicFocus.trim() && !meta.subject.trim()) {
      setError("Isi topik atau aktifkan acuan dari soal yang sudah ada.");
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setProgress(6);
    setStatusMessage("Menghubungkan ke generator AI...");

    try {
      const inlineReferenceQuestions = canUseRef
        ? existingQuestions.slice(0, 25).map((q) => ({
            questionType: q.questionType,
            topic: q.topic || "Umum",
            text: q.text.slice(0, 1200),
            options: q.options.slice(0, 8).map((o) => o.slice(0, 400)),
          }))
        : undefined;

      const res = await fetch("/api/admin/generate-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          mode: "APPEND_ONLY",
          title: meta.title,
          subject: meta.subject,
          level: meta.level,
          topicFocus: topicFocus.trim(),
          count,
          difficulty,
          optionCount,
          questionTypes: selectedTypes,
          followReferenceTypes: false,
          referenceExamId: null,
          referenceMode,
          inlineReferenceQuestions,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || "Gagal membuat soal tambahan dengan AI.");
        return;
      }

      if (!res.body) {
        setError("Server tidak mengirimkan stream respons.");
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;

          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(trimmed);
          } catch {
            continue;
          }

          if (evt.type === "progress") {
            if (typeof evt.percent === "number") setProgress(evt.percent);
            if (typeof evt.message === "string") setStatusMessage(evt.message);
          } else if (evt.type === "error") {
            setError(
              typeof evt.error === "string"
                ? evt.error
                : "Terjadi kesalahan saat membuat soal."
            );
            return;
          } else if (evt.type === "done" && evt.data) {
            const payload = evt.data as ExamImportPayload;
            completed = true;
            setProgress(100);
            onAppendQuestions(payload.questions);
            onClose();
            return;
          }
        }
      }

      if (!completed) {
        setError("Proses terputus sebelum selesai. Silakan coba lagi.");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Proses dibatalkan.");
      } else {
        setError("Gagal terhubung ke server.");
      }
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-append-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3
              id="ai-append-title"
              className="font-bold text-slate-900 text-sm"
            >
              Tambah Soal Tambahan dengan AI
            </h3>
            <p className="text-[11px] text-slate-500">
              {meta.subject} • {meta.level}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-slate-400 hover:text-slate-700 text-sm font-bold px-1.5 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleGenerate} className="p-5 space-y-4">
          {existingQuestions.length > 0 && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-2.5">
              <label className="flex items-start gap-2.5 text-xs text-indigo-950 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={generating}
                  checked={useExistingAsRef}
                  onChange={(e) => setUseExistingAsRef(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong className="block">
                    Gunakan {existingQuestions.length} soal di paket ini sebagai
                    acuan
                  </strong>
                  <span className="text-[11px] text-indigo-800/80">
                    AI akan mengikuti gaya &amp; standar paket ini tanpa
                    menduplikasi soal yang sudah ada.
                  </span>
                </span>
              </label>

              {useExistingAsRef && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => setReferenceMode("SIMILAR_VARIATION")}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                      referenceMode === "SIMILAR_VARIATION"
                        ? "border-indigo-600 bg-white text-indigo-900"
                        : "border-indigo-200 text-indigo-800/75"
                    }`}
                  >
                    Variasi Serupa
                  </button>
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => setReferenceMode("DEEPEN_TOPICS")}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                      referenceMode === "DEEPEN_TOPICS"
                        ? "border-indigo-600 bg-white text-indigo-900"
                        : "border-indigo-200 text-indigo-800/75"
                    }`}
                  >
                    Perdalam Topik
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Jumlah Soal Tambahan
              </label>
              <div className="flex items-center gap-1.5 flex-wrap">
                {[3, 5, 10, 15].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={generating}
                    onClick={() => setCount(n)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-bold cursor-pointer ${
                      count === n
                        ? "bg-blue-700 border-blue-700 text-white"
                        : "bg-white border-slate-300 text-slate-700"
                    }`}
                  >
                    {n}
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={20}
                  disabled={generating}
                  value={count}
                  onChange={(e) =>
                    setCount(
                      Math.max(1, Math.min(20, Number(e.target.value) || 1))
                    )
                  }
                  className="w-16 rounded-md border border-slate-300 px-2 py-1 text-xs font-bold text-center text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Tingkat Kesulitan
              </label>
              <select
                disabled={generating}
                value={difficulty}
                onChange={(e) =>
                  setDifficulty(
                    e.target.value as "MIXED" | "EASY" | "MEDIUM" | "HARD"
                  )
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="MIXED">Campuran (L1–L3)</option>
                <option value="EASY">Mudah (L1)</option>
                <option value="MEDIUM">Sedang (L2)</option>
                <option value="HARD">Sulit / HOTS (L3)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Tipe Soal
              </label>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["SINGLE_CHOICE", "PG"],
                    ["MULTIPLE_CHOICE", "PG Kompleks"],
                    ["TRUE_FALSE", "Benar/Salah"],
                  ] as const
                ).map(([t, label]) => {
                  const active = selectedTypes.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      disabled={generating}
                      onClick={() => toggleType(t)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                        active
                          ? "border-blue-600 bg-blue-50 text-blue-900"
                          : "border-slate-300 bg-white text-slate-600"
                      }`}
                    >
                      {active ? "✓ " : "+ "}
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Opsi PG Tunggal
              </label>
              <div className="flex gap-1.5">
                {([4, 5] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={generating}
                    onClick={() => setOptionCount(n)}
                    className={`flex-1 rounded-md border py-1 text-xs font-semibold cursor-pointer ${
                      optionCount === n
                        ? "border-blue-600 bg-blue-50 text-blue-900"
                        : "border-slate-300 bg-white text-slate-600"
                    }`}
                  >
                    {n} Opsi
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Fokus Topik / Instruksi Tambahan (Opsional)
            </label>
            <textarea
              rows={3}
              disabled={generating}
              value={topicFocus}
              onChange={(e) => setTopicFocus(e.target.value)}
              placeholder="Contoh: Fokus pada sub-bab Matriks dan Peluang, sertakan soal cerita."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
            />
          </div>

          {generating && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-700">
                <span>{statusMessage}</span>
                <span className="font-mono font-semibold">{progress}%</span>
              </div>
              <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-600 transition-all duration-300"
                  style={{ width: `${Math.max(5, progress)}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              {generating ? "Batalkan" : "Tutup"}
            </button>
            <button
              type="submit"
              disabled={generating}
              className="rounded-lg bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 px-4 py-2 text-xs font-bold text-white cursor-pointer"
            >
              {generating ? "Menyusun..." : `Buat & Gabungkan ${count} Soal`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
