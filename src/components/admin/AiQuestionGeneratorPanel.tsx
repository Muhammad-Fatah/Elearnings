"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import type { ExamImportPayload, QuestionType } from "@/lib/exam-schema";

export interface ReferenceExamOption {
  id: string;
  code: string;
  title: string;
  subject: string;
  level: string;
  durationMinutes: number;
  passingGrade: number;
  mode: "PRACTICE" | "EXAM";
  questionCount: number;
  topics: string[];
  typeCounts: {
    SINGLE_CHOICE: number;
    MULTIPLE_CHOICE: number;
    TRUE_FALSE: number;
  };
  defaultOptionCount: 4 | 5;
}

interface Props {
  referenceExams: ReferenceExamOption[];
  disabled?: boolean;
  onGenerated: (result: {
    data: ExamImportPayload;
    draftExamId: string | null;
    draftCode: string | null;
  }) => void;
}

const COUNT_PRESETS = [5, 10, 15, 20, 30] as const;

const DIFFICULTY_OPTIONS: Array<{
  value: "MIXED" | "EASY" | "MEDIUM" | "HARD";
  label: string;
  desc: string;
}> = [
  { value: "MIXED", label: "Campuran", desc: "L1 + L2 + HOTS" },
  { value: "EASY", label: "Mudah", desc: "Dasar / L1" },
  { value: "MEDIUM", label: "Sedang", desc: "Aplikasi / L2" },
  { value: "HARD", label: "Sulit (HOTS)", desc: "Penalaran / L3" },
];

export default function AiQuestionGeneratorPanel({
  referenceExams,
  disabled = false,
  onGenerated,
}: Props) {
  const [referenceExamId, setReferenceExamId] = useState<string>("");
  const [referenceMode, setReferenceMode] = useState<
    "SIMILAR_VARIATION" | "DEEPEN_TOPICS"
  >("SIMILAR_VARIATION");

  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("");
  const [level, setLevel] = useState("SMA / TKA");
  const [topicFocus, setTopicFocus] = useState("");
  const [count, setCount] = useState(10);
  const [difficulty, setDifficulty] = useState<
    "MIXED" | "EASY" | "MEDIUM" | "HARD"
  >("MIXED");
  const [optionCount, setOptionCount] = useState<4 | 5>(5);
  const [followReferenceTypes, setFollowReferenceTypes] = useState(false);
  const [selectedTypes, setSelectedTypes] = useState<QuestionType[]>([
    "SINGLE_CHOICE",
  ]);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [passingGrade, setPassingGrade] = useState(75);
  const [examMode, setExamMode] = useState<"PRACTICE" | "EXAM">("PRACTICE");

  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const selectedRefExam = useMemo(
    () => referenceExams.find((e) => e.id === referenceExamId) ?? null,
    [referenceExams, referenceExamId]
  );

  function handleSelectReferenceExam(nextId: string) {
    setReferenceExamId(nextId);
    setError("");

    const found = referenceExams.find((e) => e.id === nextId);
    if (!found) {
      setFollowReferenceTypes(false);
      return;
    }

    setSubject(found.subject);
    setLevel(found.level);
    setTitle(`Variasi — ${found.title}`);
    setDurationMinutes(found.durationMinutes);
    setPassingGrade(found.passingGrade);
    setExamMode(found.mode);
    setOptionCount(found.defaultOptionCount);
    setFollowReferenceTypes(true);

    const refTypes: QuestionType[] = [];
    if (found.typeCounts.SINGLE_CHOICE > 0) refTypes.push("SINGLE_CHOICE");
    if (found.typeCounts.MULTIPLE_CHOICE > 0) refTypes.push("MULTIPLE_CHOICE");
    if (found.typeCounts.TRUE_FALSE > 0) refTypes.push("TRUE_FALSE");
    if (refTypes.length > 0) {
      setSelectedTypes(refTypes);
    }
  }

  function toggleQuestionType(type: QuestionType) {
    setFollowReferenceTypes(false);
    setSelectedTypes((prev) => {
      if (prev.includes(type)) {
        if (prev.length === 1) return prev; // Minimal 1 tipe aktif
        return prev.filter((t) => t !== type);
      }
      return [...prev, type];
    });
  }

  function handleCancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
    setStatusMessage("");
    setProgress(0);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");

    if (!selectedRefExam && !subject.trim() && !topicFocus.trim()) {
      setError(
        "Pilih paket soal acuan atau isi minimal Mata Pelajaran dan Topik / Kisi-Kisi."
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setProgress(4);
    setStatusMessage("Menghubungkan ke generator AI...");

    try {
      const res = await fetch("/api/admin/generate-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          mode: "CREATE_DRAFT",
          title: title.trim(),
          subject: subject.trim(),
          level: level.trim(),
          topicFocus: topicFocus.trim(),
          count,
          difficulty,
          optionCount,
          questionTypes: selectedTypes,
          followReferenceTypes: Boolean(selectedRefExam && followReferenceTypes),
          referenceExamId: selectedRefExam?.id ?? null,
          referenceMode,
          durationMinutes,
          passingGrade,
          examMode,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || "Gagal memulai pembuatan soal otomatis.");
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
            completed = true;
            setProgress(100);
            onGenerated({
              data: evt.data as ExamImportPayload,
              draftExamId:
                typeof evt.draftExamId === "string" ? evt.draftExamId : null,
              draftCode:
                typeof evt.draftCode === "string" ? evt.draftCode : null,
            });
            return;
          }
        }
      }

      if (!completed) {
        setError("Proses pembuatan soal terputus sebelum selesai. Silakan coba lagi.");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Pembuatan soal dibatalkan.");
      } else {
        setError("Gagal terhubung ke server. Periksa koneksi internet Anda.");
      }
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  }

  const isLocked = disabled || generating;

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* BAGIAN 1: PILIH ACUAN PAKET SOAL TERSIMPAN */}
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-sm font-bold text-indigo-950">
              Gunakan Paket Soal Tersimpan sebagai Acuan (Opsional)
            </h3>
            <p className="text-xs text-indigo-800/80 mt-0.5">
              AI akan mempelajari gaya bahasa, topik, dan level kesulitan paket
              yang sudah Anda unggah, lalu menyusun soal baru 100% orisinal
              (cocok untuk Paket B/C atau latihan serupa).
            </p>
          </div>
          <span className="rounded-full bg-indigo-100 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800">
            {referenceExams.length} paket tersedia
          </span>
        </div>

        <select
          disabled={isLocked}
          value={referenceExamId}
          onChange={(e) => handleSelectReferenceExam(e.target.value)}
          className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-600 disabled:opacity-60"
        >
          <option value="">
            — Tanpa acuan (buat murni dari topik / materi yang ditulis di bawah)
          </option>
          {referenceExams.map((exam) => (
            <option key={exam.id} value={exam.id}>
              {exam.title} ({exam.subject} • {exam.level} • {exam.questionCount}{" "}
              soal • #{exam.code})
            </option>
          ))}
        </select>

        {selectedRefExam && (
          <div className="rounded-lg bg-white border border-indigo-200 p-3.5 space-y-3">
            <div className="flex items-start justify-between gap-2 flex-wrap text-xs">
              <div className="space-y-1">
                <p className="font-bold text-slate-900">
                  Acuan Aktif: {selectedRefExam.title}
                </p>
                <p className="text-slate-600">
                  {selectedRefExam.questionCount} soal •{" "}
                  {[
                    selectedRefExam.typeCounts.SINGLE_CHOICE > 0
                      ? `PG Tunggal (${selectedRefExam.typeCounts.SINGLE_CHOICE})`
                      : null,
                    selectedRefExam.typeCounts.MULTIPLE_CHOICE > 0
                      ? `PG Kompleks (${selectedRefExam.typeCounts.MULTIPLE_CHOICE})`
                      : null,
                    selectedRefExam.typeCounts.TRUE_FALSE > 0
                      ? `Benar/Salah (${selectedRefExam.typeCounts.TRUE_FALSE})`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" • ")}
                </p>
                {selectedRefExam.topics.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap pt-1">
                    <span className="text-[11px] font-semibold text-slate-500">
                      Topik terdeteksi:
                    </span>
                    {selectedRefExam.topics.slice(0, 8).map((t) => (
                      <span
                        key={t}
                        className="rounded bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700"
                      >
                        {t}
                      </span>
                    ))}
                    {selectedRefExam.topics.length > 8 && (
                      <span className="text-[11px] text-slate-500">
                        +{selectedRefExam.topics.length - 8} lainnya
                      </span>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleSelectReferenceExam("")}
                className="text-xs font-semibold text-red-600 hover:underline cursor-pointer disabled:opacity-50"
              >
                Lepas Acuan
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setReferenceMode("SIMILAR_VARIATION")}
                className={`text-left rounded-lg border p-2.5 transition cursor-pointer disabled:opacity-50 ${
                  referenceMode === "SIMILAR_VARIATION"
                    ? "border-indigo-600 bg-indigo-50 text-indigo-950"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-white"
                }`}
              >
                <span className="block text-xs font-bold">
                  Variasi Baru Serupa (Paket B / C)
                </span>
                <span className="block text-[11px] opacity-80 mt-0.5">
                  Gaya, topik, dan level sama; konteks &amp; angka 100% baru.
                </span>
              </button>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setReferenceMode("DEEPEN_TOPICS")}
                className={`text-left rounded-lg border p-2.5 transition cursor-pointer disabled:opacity-50 ${
                  referenceMode === "DEEPEN_TOPICS"
                    ? "border-indigo-600 bg-indigo-50 text-indigo-950"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-white"
                }`}
              >
                <span className="block text-xs font-bold">
                  Perdalam &amp; Kembangkan Topik
                </span>
                <span className="block text-[11px] opacity-80 mt-0.5">
                  Buat soal pengayaan &amp; sudut pandang baru dari topik acuan.
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* BAGIAN 2: IDENTITAS & KONFIGURASI PAKET */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="md:col-span-3">
          <label
            htmlFor="ai-title"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Judul Paket Ujian (Opsional — AI akan buatkan otomatis jika kosong)
          </label>
          <input
            id="ai-title"
            type="text"
            disabled={isLocked}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Contoh: Simulasi TKA Matematika Paket B"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
          />
        </div>

        <div>
          <label
            htmlFor="ai-subject"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Mata Pelajaran {!selectedRefExam && "*"}
          </label>
          <input
            id="ai-subject"
            type="text"
            required={!selectedRefExam}
            disabled={isLocked}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Contoh: Matematika, Biologi, Fisika"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
          />
        </div>

        <div>
          <label
            htmlFor="ai-level"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Jenjang / Target
          </label>
          <input
            id="ai-level"
            type="text"
            disabled={isLocked}
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            placeholder="Contoh: SMA Kelas 12 / TKA / SMP"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="ai-duration"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Durasi (Menit)
            </label>
            <input
              id="ai-duration"
              type="number"
              min={1}
              max={300}
              disabled={isLocked}
              value={durationMinutes}
              onChange={(e) =>
                setDurationMinutes(
                  Math.max(1, Math.min(300, Number(e.target.value) || 60))
                )
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="ai-kkm"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              KKM
            </label>
            <input
              id="ai-kkm"
              type="number"
              min={0}
              max={100}
              disabled={isLocked}
              value={passingGrade}
              onChange={(e) =>
                setPassingGrade(
                  Math.max(0, Math.min(100, Number(e.target.value) || 0))
                )
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>
      </div>

      {/* BAGIAN 3: JUMLAH SOAL, KESULITAN, TIPE, OPSI */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-slate-700">
            Jumlah Soal (1–40)
          </label>
          <div className="flex items-center gap-1.5 flex-wrap">
            {COUNT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isLocked}
                onClick={() => setCount(preset)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold border transition cursor-pointer disabled:opacity-50 ${
                  count === preset
                    ? "bg-blue-700 border-blue-700 text-white"
                    : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                }`}
              >
                {preset}
              </button>
            ))}
            <input
              type="number"
              min={1}
              max={40}
              disabled={isLocked}
              value={count}
              onChange={(e) =>
                setCount(
                  Math.max(1, Math.min(40, Number(e.target.value) || 1))
                )
              }
              className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-bold text-slate-900 text-center"
            />
          </div>
          {count > 10 && (
            <p className="text-[11px] text-slate-500">
              Akan diproses otomatis dalam {Math.ceil(count / 10)} batch agar
              kualitas soal dan pembahasan tetap optimal.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-semibold text-slate-700">
            Tingkat Kesulitan
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            {DIFFICULTY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={isLocked}
                onClick={() => setDifficulty(opt.value)}
                className={`rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer disabled:opacity-50 ${
                  difficulty === opt.value
                    ? "border-blue-600 bg-blue-50 text-blue-900"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <span className="block text-xs font-bold">{opt.label}</span>
                <span className="block text-[10px] opacity-75">{opt.desc}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-semibold text-slate-700">
              Tipe Soal yang Dihasilkan
            </label>
            {selectedRefExam && (
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isLocked}
                  checked={followReferenceTypes}
                  onChange={(e) => setFollowReferenceTypes(e.target.checked)}
                />
                Ikuti pola paket acuan
              </label>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {(
              [
                ["SINGLE_CHOICE", "PG Tunggal"],
                ["MULTIPLE_CHOICE", "PG Kompleks"],
                ["TRUE_FALSE", "Benar / Salah"],
              ] as const
            ).map(([t, label]) => {
              const active = selectedTypes.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  disabled={isLocked}
                  onClick={() => toggleQuestionType(t)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                    active && !followReferenceTypes
                      ? "border-blue-600 bg-blue-50 text-blue-900"
                      : followReferenceTypes && active
                        ? "border-indigo-400 bg-indigo-50 text-indigo-900"
                        : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {active ? "✓ " : "+ "}
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Jumlah Opsi PG
            </label>
            <div className="flex gap-1.5">
              {([4, 5] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isLocked}
                  onClick={() => setOptionCount(n)}
                  className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                    optionCount === n
                      ? "border-blue-600 bg-blue-50 text-blue-900"
                      : "border-slate-300 bg-white text-slate-600"
                  }`}
                >
                  {n} ({n === 4 ? "A–D" : "A–E"})
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Mode Paket
            </label>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setExamMode("PRACTICE")}
                className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  examMode === "PRACTICE"
                    ? "border-blue-600 bg-blue-50 text-blue-900"
                    : "border-slate-300 bg-white text-slate-600"
                }`}
              >
                Latihan
              </button>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setExamMode("EXAM")}
                className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  examMode === "EXAM"
                    ? "border-purple-600 bg-purple-50 text-purple-900"
                    : "border-slate-300 bg-white text-slate-600"
                }`}
              >
                Ujian
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* BAGIAN 4: TOPIK / KISI-KISI / MATERI REFERENSI */}
      <div>
        <label
          htmlFor="ai-topic-focus"
          className="block text-xs font-semibold text-slate-700 mb-1"
        >
          {selectedRefExam
            ? "Catatan Fokus Topik / Instruksi Tambahan (Opsional)"
            : "Topik, Kisi-Kisi, atau Ringkasan Materi *"}
        </label>
        <textarea
          id="ai-topic-focus"
          rows={4}
          required={!selectedRefExam}
          disabled={isLocked}
          value={topicFocus}
          onChange={(e) => setTopicFocus(e.target.value)}
          placeholder={
            selectedRefExam
              ? "Contoh: Fokuskan lebih banyak pada materi Turunan & Integral, gunakan konteks kehidupan sehari-hari."
              : "Contoh: Sistem Persamaan Linear 3 Variabel, Peluang Kombinatorika, dan Statistika Data Kelompok. Sertakan soal cerita berbasis tabel data."
          }
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs leading-relaxed text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
        />
      </div>

      {/* PROGRESS BAR STREAMING */}
      {generating && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
            <span>{statusMessage || "AI sedang menyusun soal..."}</span>
            <span className="font-mono">{progress}%</span>
          </div>
          <div className="w-full h-2.5 bg-blue-200/70 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${Math.max(5, progress)}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-blue-800">
            <span>
              Hasil akan otomatis disimpan sebagai <strong>DRAF</strong> dan
              dibuka di Editor untuk Anda review.
            </span>
            <button
              type="button"
              onClick={handleCancel}
              className="font-bold text-red-700 hover:underline cursor-pointer"
            >
              Batalkan
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700"
        >
          {error}
        </div>
      )}

      <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
        <p className="text-[11px] text-slate-500">
          Soal otomatis dilengkapi kunci jawaban, rumus LaTeX, dan pembahasan
          lengkap, lalu masuk ke mode <strong>Draf</strong> untuk ditinjau.
        </p>
        <button
          type="submit"
          disabled={isLocked}
          className="rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-bold px-6 py-2.5 text-sm transition cursor-pointer"
        >
          {generating
            ? "Sedang Menyusun Soal..."
            : `Buat ${count} Soal Otomatis dengan AI →`}
        </button>
      </div>
    </form>
  );
}
