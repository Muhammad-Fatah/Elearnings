import crypto from "crypto";
import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  type ExamImportPayload,
  type QuestionInput,
  type QuestionType,
} from "@/lib/exam-schema";
import {
  hydrateQuestionFromDb,
  serializeQuestionForDb,
} from "@/lib/question-utils";
import { reconcileQuestionAnswer } from "@/lib/answer-key-utils";
import { createSafeNdjsonStream } from "@/lib/stream-safe";

export const runtime = "nodejs";

const GEMINI_TIMEOUT_MS = 120_000;
const BATCH_SIZE = 10;

const inlineReferenceQuestionSchema = z.object({
  questionType: z.enum(["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"]),
  topic: z.string().trim().max(120).optional().default("Umum"),
  text: z.string().trim().min(1).max(1200),
  options: z.array(z.string().trim().max(400)).max(8).optional().default([]),
});

const generateRequestSchema = z.object({
  mode: z.enum(["CREATE_DRAFT", "APPEND_ONLY"]).default("CREATE_DRAFT"),
  title: z.string().trim().max(160).optional().default(""),
  subject: z.string().trim().max(100).optional().default(""),
  level: z.string().trim().max(80).optional().default(""),
  topicFocus: z.string().trim().max(6000).optional().default(""),
  count: z.number().int().min(1).max(40).default(10),
  difficulty: z.enum(["EASY", "MEDIUM", "HARD", "MIXED"]).default("MIXED"),
  optionCount: z.union([z.literal(4), z.literal(5)]).default(5),
  questionTypes: z
    .array(z.enum(["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"]))
    .min(1)
    .max(3)
    .default(["SINGLE_CHOICE"]),
  followReferenceTypes: z.boolean().optional().default(false),
  referenceExamId: z.string().trim().max(80).optional().nullable(),
  referenceMode: z
    .enum(["SIMILAR_VARIATION", "DEEPEN_TOPICS"])
    .default("SIMILAR_VARIATION"),
  inlineReferenceQuestions: z
    .array(inlineReferenceQuestionSchema)
    .max(25)
    .optional(),
  durationMinutes: z.number().int().min(1).max(300).optional().default(60),
  passingGrade: z.number().int().min(0).max(100).optional().default(75),
  examMode: z.enum(["PRACTICE", "EXAM"]).optional().default("PRACTICE"),
});

type GenerateRequestInput = z.infer<typeof generateRequestSchema>;

interface ReferenceSample {
  questionType: QuestionType;
  topic: string;
  text: string;
  options: string[];
}

interface RawGeneratedQuestion {
  questionType?: string;
  topic?: string;
  text?: string;
  options?: string[];
  answerLetters?: string[];
  answerIndex?: number;
  answerIndices?: number[];
  trueFalseAnswers?: boolean[];
  explanation?: string;
}

const GENERATE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    suggestedTitle: { type: Type.STRING },
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          questionType: {
            type: Type.STRING,
            enum: ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"],
          },
          topic: { type: Type.STRING },
          text: { type: Type.STRING },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          answerLetters: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          answerIndex: { type: Type.INTEGER },
          answerIndices: {
            type: Type.ARRAY,
            items: { type: Type.INTEGER },
          },
          trueFalseAnswers: {
            type: Type.ARRAY,
            items: { type: Type.BOOLEAN },
          },
          explanation: { type: Type.STRING },
        },
        required: [
          "questionType",
          "topic",
          "text",
          "options",
          "answerLetters",
          "answerIndex",
          "answerIndices",
          "trueFalseAnswers",
          "explanation",
        ],
      },
    },
  },
  required: ["suggestedTitle", "questions"],
};

const DIFFICULTY_GUIDANCE: Record<
  GenerateRequestInput["difficulty"],
  string
> = {
  EASY: "Mudah (Level L1 / C1-C2: pemahaman konsep dasar, identifikasi, perhitungan langsung).",
  MEDIUM:
    "Sedang (Level L2 / C3-C4: aplikasi konsep, analisis data/stimulus singkat, pemecahan masalah 2-3 langkah).",
  HARD: "Sulit / HOTS (Level L3 / C4-C6: penalaran mendalam, evaluasi pernyataan kompleks, sintesis multi-konsep seperti standar TKA/UTBK).",
  MIXED:
    "Campuran proporsional (sekitar 25% Mudah/L1, 50% Sedang/L2, 25% Sulit/HOTS L3).",
};

const TYPE_LABEL_MAP: Record<QuestionType, string> = {
  SINGLE_CHOICE: "SINGLE_CHOICE (Pilihan Ganda Tunggal — tepat 1 jawaban benar)",
  MULTIPLE_CHOICE:
    "MULTIPLE_CHOICE (Pilihan Ganda Kompleks — minimal 2 jawaban benar dari daftar pernyataan)",
  TRUE_FALSE:
    "TRUE_FALSE (Tabel Benar/Salah — 3 sampai 4 pernyataan dengan nilai boolean true/false masing-masing)",
};

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    lower.includes("high demand") ||
    lower.includes("quota") ||
    lower.includes("service unavailable") ||
    lower.includes("timeout")
  );
}

function canFallbackModel(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    isRetryableError(err) ||
    msg.includes("404") ||
    err instanceof SyntaxError ||
    msg.includes("Respons AI kosong")
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`AI timeout setelah ${Math.round(ms / 1000)} detik.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function pickEvenSamples<T>(items: T[], maxItems: number): T[] {
  if (items.length <= maxItems) return items;
  const result: T[] = [];
  const step = items.length / maxItems;
  for (let i = 0; i < maxItems; i++) {
    const idx = Math.min(items.length - 1, Math.floor(i * step));
    result.push(items[idx]);
  }
  return result;
}

function truncateText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function normalizeGeneratedQuestion(
  raw: RawGeneratedQuestion,
  allowedTypes: QuestionType[],
  defaultOptionCount: number
): QuestionInput | null {
  const text = String(raw.text ?? "").trim();
  if (!text) return null;

  let qType: QuestionType =
    raw.questionType === "MULTIPLE_CHOICE" || raw.questionType === "TRUE_FALSE"
      ? raw.questionType
      : "SINGLE_CHOICE";

  if (!allowedTypes.includes(qType) && allowedTypes.length > 0) {
    // Jika AI mengeluarkan tipe yang tidak diminta dan opsi cocok, tetap hormati jika valid,
    // kecuali opsi tidak valid.
    if (
      qType === "TRUE_FALSE" &&
      (!Array.isArray(raw.trueFalseAnswers) ||
        raw.trueFalseAnswers.length === 0)
    ) {
      qType = allowedTypes[0];
    }
  }

  let options = Array.isArray(raw.options)
    ? raw.options
        .map((o) =>
          String(o ?? "")
            .trim()
            .replace(/^[A-Ha-h][.)]\s+/, "")
        )
        .filter(Boolean)
    : [];

  if (qType === "TRUE_FALSE") {
    if (options.length < 2) return null;
    if (options.length > 6) options = options.slice(0, 6);
  } else {
    if (options.length < 2) return null;
    const maxOpt = qType === "SINGLE_CHOICE" ? Math.max(defaultOptionCount, 5) : 8;
    if (options.length > maxOpt) options = options.slice(0, maxOpt);
  }

  const reconciled = reconcileQuestionAnswer({
    questionType: qType,
    options,
    answerIndex: raw.answerIndex,
    answerIndices: raw.answerIndices,
    trueFalseAnswers: raw.trueFalseAnswers,
    answerLetters: raw.answerLetters,
    explanation: raw.explanation,
  });

  // Pastikan MULTIPLE_CHOICE minimal memiliki 1 jawaban valid
  const finalIndices =
    qType === "MULTIPLE_CHOICE"
      ? reconciled.answerIndices.length > 0
        ? reconciled.answerIndices
        : [0]
      : [];

  const finalTf =
    qType === "TRUE_FALSE"
      ? options.map((_, i) => Boolean(reconciled.trueFalseAnswers[i]))
      : [];

  return {
    questionType: qType,
    topic: String(raw.topic ?? "Umum").trim() || "Umum",
    text,
    options,
    answerIndex:
      qType === "SINGLE_CHOICE"
        ? Math.min(Math.max(0, reconciled.answerIndex), options.length - 1)
        : qType === "MULTIPLE_CHOICE"
          ? finalIndices[0] ?? 0
          : 0,
    answerIndices: finalIndices,
    trueFalseAnswers: finalTf,
    explanation: String(raw.explanation ?? "").trim(),
    needsImage: false,
    imageHint: "",
    imageUrl: null,
    imageUrls: [],
  };
}

function buildBatchPrompt(params: {
  batchCount: number;
  batchIndex: number;
  totalBatches: number;
  totalRequested: number;
  subject: string;
  level: string;
  topicFocus: string;
  difficulty: GenerateRequestInput["difficulty"];
  optionCount: 4 | 5;
  allowedTypes: QuestionType[];
  referenceMeta: {
    title: string;
    subject: string;
    level: string;
    totalQuestions: number;
    topics: string[];
    typeSummary: string;
  } | null;
  referenceMode: GenerateRequestInput["referenceMode"];
  referenceSamples: ReferenceSample[];
  previousSummaries: string[];
}): string {
  const {
    batchCount,
    batchIndex,
    totalBatches,
    totalRequested,
    subject,
    level,
    topicFocus,
    difficulty,
    optionCount,
    allowedTypes,
    referenceMeta,
    referenceMode,
    referenceSamples,
    previousSummaries,
  } = params;

  const lines: string[] = [
    "Kamu adalah ahli penyusun soal CBT/TKA/UTBK profesional berbahasa Indonesia dengan akurasi konsep dan kunci jawaban tinggi.",
    `Buat TEPAT ${batchCount} soal baru yang orisinal, terstruktur, jelas, dan siap diujikan.`,
    totalBatches > 1
      ? `(Ini adalah batch ke-${batchIndex + 1} dari ${totalBatches}, total target keseluruhan ${totalRequested} soal.)`
      : "",
    "",
    "SPESIFIKASI PAKET SOAL:",
    `- Mata Pelajaran: ${subject || "Umum"}`,
    `- Jenjang / Target: ${level || "Umum"}`,
    `- Tingkat Kesulitan: ${DIFFICULTY_GUIDANCE[difficulty]}`,
    `- Jumlah Opsi untuk PG Tunggal: tepat ${optionCount} opsi (A sampai ${optionCount === 4 ? "D" : "E"}), tanpa awalan huruf "A. " di dalam string opsi.`,
    `- Tipe Soal yang Diizinkan:`,
    ...allowedTypes.map((t) => `  • ${TYPE_LABEL_MAP[t]}`),
  ];

  if (topicFocus) {
    lines.push(
      "",
      "TOPIK / KISI-KISI / MATERI FOKUS DARI PENGAJAR:",
      topicFocus
    );
  }

  if (referenceMeta && referenceSamples.length > 0) {
    lines.push(
      "",
      "=== ACUAN PAKET SOAL YANG SUDAH ADA ===",
      `Judul Acuan: ${referenceMeta.title} (${referenceMeta.subject} • ${referenceMeta.level} • ${referenceMeta.totalQuestions} soal)`,
      referenceMeta.topics.length > 0
        ? `Daftar Topik di Paket Acuan: ${referenceMeta.topics.join(", ")}`
        : "",
      referenceMeta.typeSummary
        ? `Komposisi Tipe di Paket Acuan: ${referenceMeta.typeSummary}`
        : "",
      referenceMode === "SIMILAR_VARIATION"
        ? "INSTRUKSI MODE ACUAN (VARIASI SERUPA / PAKET B): Pertahankan gaya bahasa, tingkat kognitif, struktur stimulus, dan cakupan kompetensi yang SETARA dengan contoh soal acuan di bawah, tetapi WAJIB menciptakan konteks cerita, angka, data, dan pernyataan yang 100% BARU. DILARANG menyalin atau hanya mengganti sedikit kata dari soal acuan."
        : "INSTRUKSI MODE ACUAN (PENGEMBANGAN TOPIK LANJUTAN): Gunakan topik dan standar kualitas paket acuan sebagai dasar, lalu kembangkan menjadi soal-soal baru yang menguji sudut pandang, aplikasi, atau sub-konsep lanjutan yang masih relevan.",
      "",
      "CONTOH SOAL ACUAN (hanya sebagai referensi gaya, topik, dan level — JANGAN DISALIN):"
    );

    referenceSamples.forEach((s, idx) => {
      const optPreview = s.options
        .slice(0, 5)
        .map((o) => truncateText(o, 70))
        .join(" | ");
      lines.push(
        `[Acuan ${idx + 1} | ${s.questionType} | Topik: ${s.topic}] ${truncateText(s.text, 260)}${optPreview ? ` (Opsi: ${optPreview})` : ""}`
      );
    });
  }

  if (previousSummaries.length > 0) {
    lines.push(
      "",
      "SOAL YANG SUDAH DIBUAT PADA BATCH SEBELUMNYA (WAJIB BERBEDA — JANGAN DUPLIKASI IDE/ANGKA/PERTANYAAN):"
    );
    previousSummaries.forEach((summary, idx) => {
      lines.push(`${idx + 1}. ${summary}`);
    });
  }

  lines.push(
    "",
    "ATURAN TEKNIS & KUALITAS WAJIB:",
    "1. JANGAN membuat soal yang bergantung pada gambar eksternal (hindari 'Perhatikan gambar berikut...' kecuali data disajikan utuh dalam tabel Markdown atau deskripsi teks/rumus LaTeX).",
    "2. Gunakan LaTeX inline ($...$) atau blok ($$...$$) untuk semua rumus matematika, fisika, dan kimia.",
    "3. Untuk tabel data dalam stimulus soal, tulis sebagai tabel Markdown rapi di dalam 'text'.",
    "4. Distribusi kunci jawaban PG Tunggal harus bervariasi secara wajar (tidak menumpuk di satu huruf saja).",
    "5. Pastikan setiap pengecoh (distractor) masuk akal secara pedagogis dan tidak ambigu — hanya ada 1 jawaban tepat untuk SINGLE_CHOICE.",
    "6. Isi 'answerLetters', 'answerIndex', 'answerIndices', dan 'trueFalseAnswers' secara 100% KONSISTEN:",
    "   - SINGLE_CHOICE: answerLetters=['C'], answerIndex=2, answerIndices=[], trueFalseAnswers=[].",
    "   - MULTIPLE_CHOICE: minimal 2 pernyataan benar, misal answerLetters=['A','D'], answerIndices=[0,3], answerIndex=0, trueFalseAnswers=[].",
    "   - TRUE_FALSE: 3-4 pernyataan di 'options', trueFalseAnswers dengan panjang SAMA PERSIS dengan options, answerLetters=[], answerIndex=0, answerIndices=[].",
    "7. Tulis 'explanation' secara mendalam, terstruktur, dan akurat (verifikasi ulang semua hitungan SEBELUM menetapkan kunci jawaban) dengan format:",
    "   - **Konsep Inti:** penjelasan teori/prinsip dasar.",
    "   - **Langkah Penyelesaian:** (untuk soal hitungan/analisis) jabarkan langkah demi langkah dengan LaTeX.",
    "   - **Analisis Opsi/Pernyataan:** jelaskan alasan jawaban benar dan mengapa opsi lain salah.",
    "   - **Kesimpulan:** 1 kalimat tegas menyebutkan jawaban akhir yang benar.",
    "8. Jika judul paket belum ditetapkan, isi 'suggestedTitle' dengan judul paket ujian yang profesional dalam Bahasa Indonesia."
  );

  return lines.filter((line) => line !== undefined).join("\n");
}

async function createDraftExamRecord(
  userId: string,
  payload: ExamImportPayload
): Promise<{ id: string; code: string; questionIds: string[] }> {
  const code = crypto.randomBytes(3).toString("hex").toUpperCase();
  const exam = await prisma.exam.create({
    data: {
      code,
      title: payload.meta.title,
      subject: payload.meta.subject,
      level: payload.meta.level,
      durationMinutes: payload.meta.durationMinutes,
      passingGrade: payload.meta.passingGrade,
      allowShuffle: payload.meta.allowShuffle,
      showDiscussion: payload.meta.showDiscussion,
      mode: payload.meta.mode,
      status: "DRAFT",
      isActive: false,
      authorId: userId,
      questions: {
        create: payload.questions.map((q, idx) =>
          serializeQuestionForDb(q, idx + 1)
        ),
      },
    },
    select: {
      id: true,
      code: true,
      questions: {
        orderBy: { order: "asc" },
        select: { id: true },
      },
    },
  });

  return {
    id: exam.id,
    code: exam.code,
    questionIds: exam.questions.map((q) => q.id),
  };
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY belum diatur di environment server." },
      { status: 500 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Format permintaan JSON tidak valid." },
      { status: 400 }
    );
  }

  const parsed = generateRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue =
      parsed.error.issues[0]?.message || "Parameter pembuatan soal tidak valid.";
    return NextResponse.json({ error: firstIssue }, { status: 400 });
  }

  const input = parsed.data;

  // Validasi awal: harus ada minimal paket acuan, acuan inline, atau topik/mapel
  const hasReferenceExam = Boolean(input.referenceExamId);
  const hasInlineRef = Boolean(
    input.inlineReferenceQuestions && input.inlineReferenceQuestions.length > 0
  );
  if (!hasReferenceExam && !hasInlineRef && !input.subject && !input.topicFocus) {
    return NextResponse.json(
      {
        error:
          "Pilih paket soal acuan atau isi minimal Mata Pelajaran / Topik Materi terlebih dahulu.",
      },
      { status: 400 }
    );
  }

  return createSafeNdjsonStream(async ({ send, isClosed }) => {
    const heartbeat = setInterval(() => {
      if (!isClosed()) {
        send({ type: "heartbeat", ts: Date.now() });
      }
    }, 12_000);

    try {
      send({
        type: "progress",
        percent: 5,
        message: "Menyiapkan spesifikasi dan referensi soal...",
      });

      let referenceSamples: ReferenceSample[] = [];
      let referenceMeta: {
        title: string;
        subject: string;
        level: string;
        totalQuestions: number;
        topics: string[];
        typeSummary: string;
      } | null = null;
      let refAllowedTypes: QuestionType[] = [];

      if (input.referenceExamId) {
        const refExam = await prisma.exam.findFirst({
          where: { id: input.referenceExamId, authorId: session.userId },
          include: {
            questions: { orderBy: { order: "asc" } },
          },
        });

        if (!refExam) {
          send({
            type: "error",
            error: "Paket soal acuan tidak ditemukan atau bukan milik akun Anda.",
          });
          return;
        }

        if (refExam.questions.length === 0) {
          send({
            type: "error",
            error: "Paket soal acuan belum memiliki soal untuk dijadikan referensi.",
          });
          return;
        }

        const hydrated = refExam.questions.map(hydrateQuestionFromDb);
        const typeCounts: Record<QuestionType, number> = {
          SINGLE_CHOICE: 0,
          MULTIPLE_CHOICE: 0,
          TRUE_FALSE: 0,
        };
        const topicSet = new Set<string>();

        for (const q of hydrated) {
          typeCounts[q.questionType] = (typeCounts[q.questionType] ?? 0) + 1;
          if (q.topic && q.topic !== "Umum") topicSet.add(q.topic);
        }

        refAllowedTypes = (
          ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"] as const
        ).filter((t) => typeCounts[t] > 0);

        const typeParts: string[] = [];
        if (typeCounts.SINGLE_CHOICE > 0)
          typeParts.push(`PG Tunggal (${typeCounts.SINGLE_CHOICE})`);
        if (typeCounts.MULTIPLE_CHOICE > 0)
          typeParts.push(`PG Kompleks (${typeCounts.MULTIPLE_CHOICE})`);
        if (typeCounts.TRUE_FALSE > 0)
          typeParts.push(`Benar/Salah (${typeCounts.TRUE_FALSE})`);

        referenceMeta = {
          title: refExam.title,
          subject: refExam.subject,
          level: refExam.level,
          totalQuestions: hydrated.length,
          topics: Array.from(topicSet).slice(0, 18),
          typeSummary: typeParts.join(", "),
        };

        referenceSamples = pickEvenSamples(hydrated, 16).map((q) => ({
          questionType: q.questionType,
          topic: q.topic,
          text: q.text,
          options: q.options,
        }));
      } else if (
        input.inlineReferenceQuestions &&
        input.inlineReferenceQuestions.length > 0
      ) {
        const inline = input.inlineReferenceQuestions;
        const typeCounts: Record<QuestionType, number> = {
          SINGLE_CHOICE: 0,
          MULTIPLE_CHOICE: 0,
          TRUE_FALSE: 0,
        };
        const topicSet = new Set<string>();
        for (const q of inline) {
          typeCounts[q.questionType] += 1;
          if (q.topic && q.topic !== "Umum") topicSet.add(q.topic);
        }
        refAllowedTypes = (
          ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"] as const
        ).filter((t) => typeCounts[t] > 0);

        const typeParts: string[] = [];
        if (typeCounts.SINGLE_CHOICE > 0)
          typeParts.push(`PG Tunggal (${typeCounts.SINGLE_CHOICE})`);
        if (typeCounts.MULTIPLE_CHOICE > 0)
          typeParts.push(`PG Kompleks (${typeCounts.MULTIPLE_CHOICE})`);
        if (typeCounts.TRUE_FALSE > 0)
          typeParts.push(`Benar/Salah (${typeCounts.TRUE_FALSE})`);

        referenceMeta = {
          title: input.title || "Paket Aktif di Editor",
          subject: input.subject || "Umum",
          level: input.level || "Umum",
          totalQuestions: inline.length,
          topics: Array.from(topicSet).slice(0, 15),
          typeSummary: typeParts.join(", "),
        };

        referenceSamples = pickEvenSamples(inline, 14).map((q) => ({
          questionType: q.questionType,
          topic: q.topic || "Umum",
          text: q.text,
          options: q.options ?? [],
        }));
      }

      const resolvedSubject =
        input.subject || referenceMeta?.subject || "Umum";
      const resolvedLevel = input.level || referenceMeta?.level || "Umum";
      const resolvedTypes: QuestionType[] =
        input.followReferenceTypes && refAllowedTypes.length > 0
          ? refAllowedTypes
          : input.questionTypes;

      const ai = new GoogleGenAI({ apiKey });
      const fastModel = process.env.GEMINI_FAST_MODEL || "gemini-3.8-flash";
      const smartModel = process.env.GEMINI_SMART_MODEL || "gemini-4-hydrogen";
      const modelsToTry = Array.from(
        new Set([fastModel, smartModel, "gemini-3.5-flash-lite"])
      );

      // Bagi jumlah soal ke dalam beberapa batch (maks 10 soal per panggilan)
      const batchSizes: number[] = [];
      let remaining = input.count;
      while (remaining > 0) {
        const size = Math.min(BATCH_SIZE, remaining);
        batchSizes.push(size);
        remaining -= size;
      }

      const allQuestions: QuestionInput[] = [];
      const previousSummaries: string[] = [];
      let suggestedTitle = "";
      let lastModelUsed = modelsToTry[0];

      for (let bIdx = 0; bIdx < batchSizes.length; bIdx++) {
        if (isClosed()) return;
        const batchCount = batchSizes[bIdx];
        const basePercent = Math.round(12 + (bIdx / batchSizes.length) * 76);

        send({
          type: "progress",
          percent: basePercent,
          message:
            batchSizes.length > 1
              ? `Menyusun batch ${bIdx + 1}/${batchSizes.length} (${batchCount} soal baru)...`
              : `Menyusun ${batchCount} soal baru & pembahasan lengkap dengan AI...`,
        });

        const prompt = buildBatchPrompt({
          batchCount,
          batchIndex: bIdx,
          totalBatches: batchSizes.length,
          totalRequested: input.count,
          subject: resolvedSubject,
          level: resolvedLevel,
          topicFocus: input.topicFocus,
          difficulty: input.difficulty,
          optionCount: input.optionCount,
          allowedTypes: resolvedTypes,
          referenceMeta,
          referenceMode: input.referenceMode,
          referenceSamples,
          previousSummaries,
        });

        let batchParsed: {
          suggestedTitle?: string;
          questions?: RawGeneratedQuestion[];
        } | null = null;
        let lastErr: unknown = null;

        for (const modelName of modelsToTry) {
          if (isClosed()) return;
          try {
            const response = await withTimeout(
              ai.models.generateContent({
                model: modelName,
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                config: {
                  responseMimeType: "application/json",
                  responseSchema: GENERATE_RESPONSE_SCHEMA,
                  temperature: 0.7,
                },
              }),
              GEMINI_TIMEOUT_MS
            );

            const text = response.text?.trim();
            if (!text) {
              throw new Error("Respons AI kosong.");
            }
            batchParsed = JSON.parse(text);
            lastModelUsed = modelName;
            break;
          } catch (err) {
            lastErr = err;
            console.warn(
              `[generate-questions] Model ${modelName} gagal pada batch ${bIdx + 1}:`,
              err instanceof Error ? err.message : err
            );
            if (!canFallbackModel(err)) break;
          }
        }

        if (!batchParsed || !Array.isArray(batchParsed.questions)) {
          send({
            type: "error",
            error:
              lastErr instanceof Error
                ? `Gagal menghasilkan soal (batch ${bIdx + 1}): ${lastErr.message}`
                : "AI gagal menghasilkan soal. Silakan coba lagi.",
          });
          return;
        }

        if (!suggestedTitle && typeof batchParsed.suggestedTitle === "string") {
          suggestedTitle = batchParsed.suggestedTitle.trim();
        }

        const normalizedBatch: QuestionInput[] = [];
        for (const rawQ of batchParsed.questions) {
          const clean = normalizeGeneratedQuestion(
            rawQ,
            resolvedTypes,
            input.optionCount
          );
          if (clean) {
            normalizedBatch.push(clean);
            previousSummaries.push(
              `[${clean.topic}] ${truncateText(clean.text, 110)}`
            );
          }
        }

        allQuestions.push(...normalizedBatch);

        const donePercent = Math.round(
          12 + ((bIdx + 1) / batchSizes.length) * 78
        );
        send({
          type: "progress",
          percent: donePercent,
          message: `Terkumpul ${allQuestions.length} dari ${input.count} soal (${lastModelUsed})...`,
        });
      }

      if (allQuestions.length === 0) {
        send({
          type: "error",
          error:
            "AI tidak menghasilkan soal yang valid. Coba perjelas topik atau kurangi jumlah soal.",
        });
        return;
      }

      // Batasi tepat sejumlah yang diminta jika AI menghasilkan lebih
      const finalQuestions = allQuestions.slice(0, input.count);

      const finalTitle =
        input.title ||
        suggestedTitle ||
        (referenceMeta
          ? `Variasi — ${referenceMeta.title}`
          : `Latihan ${resolvedSubject} (${resolvedLevel})`);

      const payload: ExamImportPayload = {
        meta: {
          title: finalTitle,
          subject: resolvedSubject,
          level: resolvedLevel,
          durationMinutes: input.durationMinutes,
          passingGrade: input.passingGrade,
          allowShuffle: true,
          showDiscussion: true,
          mode: input.examMode,
        },
        questions: finalQuestions,
      };

      let draftExamId: string | null = null;
      let draftCode: string | null = null;

      if (input.mode === "CREATE_DRAFT") {
        send({
          type: "progress",
          percent: 94,
          message: "Menyimpan paket soal sebagai draf di database...",
        });

        const created = await createDraftExamRecord(session.userId, payload);
        draftExamId = created.id;
        draftCode = created.code;
        payload.questions = payload.questions.map((q, idx) => ({
          ...q,
          id: created.questionIds[idx],
        }));
      }

      send({
        type: "done",
        data: payload,
        draftExamId,
        draftCode,
        modelUsed: lastModelUsed,
        referenceTitle: referenceMeta?.title ?? null,
      });
    } finally {
      clearInterval(heartbeat);
    }
  });
}
