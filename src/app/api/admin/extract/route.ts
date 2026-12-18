import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import sharp from "sharp";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  examImportSchema,
  type ExamImportPayload,
  type QuestionType,
} from "@/lib/exam-schema";
import { parseSpreadsheetFile } from "@/lib/excel-parser";
import { serializeQuestionForDb } from "@/lib/question-utils";
import {
  cleanupOldTempUploads,
  saveUploadBuffer,
} from "@/lib/upload-storage";

export const runtime = "nodejs";

const execFileAsync = promisify(execFile);

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SPREADSHEET_EXTS = new Set(["xlsx", "csv"]);
const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_FILES = 25;
const MAX_TOTAL_PAGES = 30;
const BOX_CONCURRENCY = 2;

const NATIVE_DOC_PROMPT = `Kamu adalah ahli pembuat bank soal CBT berpresisi tinggi.
Tugasmu mengekstrak SELURUH soal dari seluruh lampiran (PDF, rangkaian foto lembar soal berurutan, dan/atau tabel Excel) menjadi data JSON terstruktur yang bersih, lengkap, dan akurat.

ATURAN KLASIFIKASI 3 TIPE SOAL ("questionType"):
1. "SINGLE_CHOICE" (Pilihan Ganda Tunggal — 1 jawaban benar):
   - Masukkan teks pilihan jawaban ke "options" (hapus awalan huruf A., B., C., D., E.).
   - Isi "answerIndex" (0=A, 1=B, dst.). Set "answerIndices": [], "trueFalseAnswers": [].
2. "MULTIPLE_CHOICE" (Pilihan Ganda Kompleks — "Jawaban benar lebih dari satu", kotak centang):
   - Masukkan setiap pernyataan/opsi kotak centang ke array "options".
   - Isi "answerIndices" dengan SEMUA indeks pernyataan yang benar (indeks 0-based, urut naik, misal [0, 2]).
   - Set "answerIndex" ke elemen pertama "answerIndices" dan "trueFalseAnswers": [].
3. "TRUE_FALSE" (Tabel Benar/Salah, Sesuai/Tidak Sesuai, atau Ya/Tidak per pernyataan):
   - Di "text", tulis HANYA teks pengantar/pertanyaan soalnya saja — JANGAN tulis ulang tabel kosong Benar/Salah di dalam "text".
   - Masukkan setiap baris pernyataan ke array "options".
   - Isi "trueFalseAnswers" berupa array boolean (true=Benar/Sesuai/Ya, false=Salah/Tidak Sesuai/Tidak) dengan jumlah elemen SAMA PERSIS dengan jumlah "options".
   - Set "answerIndex": 0, "answerIndices": [].

ATURAN UMUM EKSTRAKSI:
- Baca seluruh dokumen/foto secara berurutan sebagai SATU KESATUAN paket soal. Gabungkan secara utuh soal yang teks, gambar, atau opsinya bersambung ke halaman berikutnya.
- Jika ada lampiran ditandai KUNCI JAWABAN / PEMBAHASAN, wajib ikuti kunci tersebut. Jika tidak ada, analisis secara cermat dan pilih jawaban paling akurat secara akademis.
- Untuk teks bacaan bersama (misal "Teks berikut untuk soal nomor 3-5"), salin teks bacaan tersebut ke masing-masing soal terkait agar mandiri saat diacak.
- Untuk tabel data informasi di dalam stimulus soal (bukan tabel jawaban Benar/Salah), tulis rapi sebagai tabel Markdown di dalam "text".
- Tulis rumus matematika/fisika/kimia dalam format LaTeX inline ($...$).
- Tulis "explanation" SEDETAIL MUNGKIN dan terstruktur layaknya penjelasan guru privat agar siswa yang salah bisa langsung paham sepenuhnya (DILARANG menyingkat hanya 1-3 kalimat). Gunakan pemisah baris (\n), penebalan **...**, daftar poin (- ), dan LaTeX ($...$ / $$...$$) dengan struktur lengkap berikut:
  a. **Konsep Inti:** Jelaskan teori, hukum, atau prinsip dasar yang diujikan pada soal.
  b. **Identifikasi Gambar/Data (jika ada):** Jika soal merujuk pada gambar, diagram, grafik, atau panel berlabel (misal (1)-(4), (I)-(IV), K/L/M, P/Q/R/S), identifikasi dan jelaskan arti/nama SETIAP label satu per satu secara lengkap sebelum menyimpulkan.
  c. **Langkah Penyelesaian (jika soal hitungan/eksakta):** Tuliskan bertahap mulai dari Diketahui, Ditanya, Rumus, hingga perhitungan lengkap langkah demi langkah tanpa ada yang dilompati.
  d. **Analisis Setiap Opsi / Pernyataan:**
     - Untuk SINGLE_CHOICE: Jelaskan secara mendalam alasan kunci jawaban benar, lalu bedah singkat mengapa MASING-MASING opsi pengecoh lainnya salah.
     - Untuk MULTIPLE_CHOICE: Evaluasi SETIAP opsi/pernyataan satu per satu (sebutkan Benar atau Salah beserta alasannya), lalu simpulkan seluruh pernyataan yang benar.
     - Untuk TRUE_FALSE: Bahas SETIAP pernyataan secara berurutan (Pernyataan 1, 2, 3, dst.), sebutkan status **Benar** atau **Salah**, jelaskan alasannya, dan berikan perbaikan konsep yang tepat untuk pernyataan yang Salah.
  e. **Kesimpulan:** Tutup dengan 1 kalimat penegasan jawaban akhir yang tepat.

ATURAN PENANDAAN GAMBAR & LINTAS HALAMAN:
- Jika soal merujuk pada gambar, foto, ilustrasi, diagram, grafik, peta, teka-teki silang, atau panel visual:
  1. Set "needsImage": true.
  2. Isi "imageHint" dengan deskripsi spesifik visualnya (misal: "Gambar rangka sendi berlabel K, L di halaman sebelumnya dan sendi kaki M di halaman berikutnya").
  3. Isi "imagePages" berupa array nomor halaman visual ASLI (1-based) tempat gambar berada.
     PENTING: Jika ilustrasi satu soal terpecah di DUA halaman berurutan (misal bagian atas/panel (1)-(2) di bawah Halaman 6 dan bagian bawah/panel (3)-(4) di atas Halaman 7), WAJIB masukkan KEDUA halaman tersebut di "imagePages", contoh [6, 7]!
- Jika soal hanya teks murni: set "needsImage": false, "imageHint": "", "imagePages": [].`;

const BOX_DETECT_PROMPT = `Kamu adalah spesialis deteksi area gambar (bounding box) untuk lembar soal ujian.
Diberikan 1 gambar halaman ujian beresolusi tinggi dan daftar item gambar yang ada pada halaman ini.

ATURAN WAJIB BOUNDING BOX [ymin, xmin, ymax, xmax] (integer skala 0 sampai 1000):
1. PRIORITAS UTAMA — JANGAN PERNAH MEMOTONG GAMBAR: Pastikan 100% area ilustrasi, bingkai, panah, sumbu grafik, dan seluruh label penunjuk yang muncul di halaman ini masuk utuh. Sisakan ruang putih aman (sekitar 8-12 unit skala 0-1000 di sekeliling tepi terluar gambar).
2. WAJIB SERTAKAN semua label bagian gambar di sekitar ilustrasi: angka (1)-(4), romawi (I)-(IV), huruf K/L/M/P/Q/R/S/A-D, panah, keterangan gambar, atau kotak teka-teki silang.
3. JANGAN SERTAKAN teks kalimat soal di luar gambar ("Perhatikan gambar berikut!", nomor soal di margin kiri, paragraf pertanyaan, tabel pilihan, atau opsi jawaban).
4. Jika gambar soal terpecah lintas halaman, lingkupi secara utuh BAGIAN GAMBAR YANG MUNCUL DI HALAMAN INI saja.
5. Jika gambar untuk itemId tertentu ternyata tidak ada di halaman ini, kembalikan "box": [].`;

const DOC_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    meta: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        subject: { type: Type.STRING },
        level: { type: Type.STRING },
        durationMinutes: { type: Type.INTEGER },
        passingGrade: { type: Type.INTEGER },
        allowShuffle: { type: Type.BOOLEAN },
        showDiscussion: { type: Type.BOOLEAN },
      },
      required: [
        "title",
        "subject",
        "level",
        "durationMinutes",
        "passingGrade",
        "allowShuffle",
        "showDiscussion",
      ],
    },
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
          options: { type: Type.ARRAY, items: { type: Type.STRING } },
          answerIndex: { type: Type.INTEGER },
          answerIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          trueFalseAnswers: {
            type: Type.ARRAY,
            items: { type: Type.BOOLEAN },
          },
          explanation: { type: Type.STRING },
          needsImage: { type: Type.BOOLEAN },
          imageHint: { type: Type.STRING },
          imagePages: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        },
        required: [
          "questionType",
          "topic",
          "text",
          "options",
          "answerIndex",
          "answerIndices",
          "trueFalseAnswers",
          "explanation",
          "needsImage",
          "imageHint",
          "imagePages",
        ],
      },
    },
  },
  required: ["meta", "questions"],
};

const BOX_DETECT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    boxes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          itemId: { type: Type.INTEGER },
          box: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        },
        required: ["itemId", "box"],
      },
    },
  },
  required: ["boxes"],
};

type Part =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

type ImagePartEntry = {
  page: number;
  box: number[];
  url?: string;
};

type RawQuestion = {
  questionType?: string;
  topic?: string;
  text?: string;
  options?: string[];
  answerIndex?: number;
  answerIndices?: number[];
  trueFalseAnswers?: boolean[];
  explanation?: string;
  needsImage?: boolean;
  imageHint?: string;
  imagePage?: number;
  imagePages?: number[];
  imageUrl?: string | null;
  imageUrls?: string[];
  imageParts?: ImagePartEntry[];
};

type DocExtraction = {
  meta?: Record<string, unknown>;
  questions?: RawQuestion[];
};

function getFileExt(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

function classifyFile(
  file: File
): "pdf" | "image" | "spreadsheet" | "unsupported" {
  const ext = getFileExt(file.name);
  if (file.type === "application/pdf" || ext === "pdf") return "pdf";
  if (IMAGE_MIMES.has(file.type) || ["jpg", "jpeg", "png", "webp"].includes(ext))
    return "image";
  if (
    SPREADSHEET_EXTS.has(ext) ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    file.type === "text/csv"
  ) {
    return "spreadsheet";
  }
  return "unsupported";
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("429") ||
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.toLowerCase().includes("high demand") ||
    msg.toLowerCase().includes("quota")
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

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err) || attempt === maxRetries) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2500));
    }
  }
  throw lastError;
}

async function pdfToPageBuffers(pdfBuffer: Buffer): Promise<Buffer[]> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cbt-pdf-"));
  try {
    const pdfPath = path.join(tmpDir, "input.pdf");
    const outPrefix = path.join(tmpDir, "page");
    await writeFile(pdfPath, pdfBuffer);

    await execFileAsync("pdftoppm", ["-jpeg", "-r", "150", pdfPath, outPrefix]);

    const files = (await readdir(tmpDir))
      .filter((f) => f.startsWith("page-") && f.endsWith(".jpg"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const pages: Buffer[] = [];
    for (const file of files) {
      pages.push(await readFile(path.join(tmpDir, file)));
    }
    return pages;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function saveTempPagePreview(
  pageBuffer: Buffer,
  pageNumber: number
): Promise<string> {
  const previewBuffer = await sharp(pageBuffer)
    .resize({ width: 1400, withoutEnlargement: true })
    .webp({ quality: 84 })
    .toBuffer();

  const saved = await saveUploadBuffer(previewBuffer, {
    prefix: `page${pageNumber}`,
    ext: "webp",
    isTemp: true,
  });
  return saved.url;
}

function isValidBox(box: unknown): box is [number, number, number, number] {
  if (!Array.isArray(box) || box.length !== 4) return false;
  if (box.some((n) => typeof n !== "number" || Number.isNaN(n))) return false;
  const [y1, x1, y2, x2] = box;
  return (
    y2 > y1 + 10 &&
    x2 > x1 + 10 &&
    y1 >= 0 &&
    x1 >= 0 &&
    y2 <= 1000 &&
    x2 <= 1000
  );
}

async function autoCropAndSave(
  pageBuffer: Buffer,
  box: number[]
): Promise<{ url: string; box: [number, number, number, number] } | null> {
  if (!isValidBox(box)) return null;

  const [rawYmin, rawXmin, rawYmax, rawXmax] = box;

  const { data: gray, info } = await sharp(pageBuffer)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const imgW = info.width;
  const imgH = info.height;
  if (imgW < 20 || imgH < 20) return null;

  let left = Math.max(0, Math.floor((rawXmin / 1000) * imgW));
  let top = Math.max(0, Math.floor((rawYmin / 1000) * imgH));
  let right = Math.min(imgW - 1, Math.ceil((rawXmax / 1000) * imgW));
  let bottom = Math.min(imgH - 1, Math.ceil((rawYmax / 1000) * imgH));

  const INK_THRESHOLD = 235;
  const GAP_TO_STOP = 5;
  const maxExpandX = Math.round(imgW * 0.08);
  const maxExpandY = Math.round(imgH * 0.06);

  const rowHasInk = (y: number, xStart: number, xEnd: number): boolean => {
    if (y < 0 || y >= imgH) return false;
    let inkCount = 0;
    const offset = y * imgW;
    const minInk = Math.max(2, Math.floor((xEnd - xStart) * 0.002));
    for (let x = xStart; x <= xEnd; x++) {
      if (gray[offset + x] < INK_THRESHOLD) {
        inkCount++;
        if (inkCount >= minInk) return true;
      }
    }
    return false;
  };

  const colHasInk = (x: number, yStart: number, yEnd: number): boolean => {
    if (x < 0 || x >= imgW) return false;
    let inkCount = 0;
    const minInk = Math.max(2, Math.floor((yEnd - yStart) * 0.002));
    for (let y = yStart; y <= yEnd; y++) {
      if (gray[y * imgW + x] < INK_THRESHOLD) {
        inkCount++;
        if (inkCount >= minInk) return true;
      }
    }
    return false;
  };

  const origTop = top;
  const origBottom = bottom;
  const origLeft = left;
  const origRight = right;

  for (let pass = 0; pass < 2; pass++) {
    if (
      rowHasInk(top, left, right) ||
      rowHasInk(Math.min(bottom, top + 2), left, right)
    ) {
      let whiteStreak = 0;
      let y = top;
      const limit = Math.max(0, origTop - maxExpandY);
      while (y > limit) {
        y--;
        if (rowHasInk(y, left, right)) whiteStreak = 0;
        else {
          whiteStreak++;
          if (whiteStreak >= GAP_TO_STOP) break;
        }
      }
      top = Math.max(0, y + whiteStreak);
    }

    if (
      rowHasInk(bottom, left, right) ||
      rowHasInk(Math.max(top, bottom - 2), left, right)
    ) {
      let whiteStreak = 0;
      let y = bottom;
      const limit = Math.min(imgH - 1, origBottom + maxExpandY);
      while (y < limit) {
        y++;
        if (rowHasInk(y, left, right)) whiteStreak = 0;
        else {
          whiteStreak++;
          if (whiteStreak >= GAP_TO_STOP) break;
        }
      }
      bottom = Math.min(imgH - 1, y - whiteStreak);
    }

    if (
      colHasInk(left, top, bottom) ||
      colHasInk(Math.min(right, left + 2), top, bottom)
    ) {
      let whiteStreak = 0;
      let x = left;
      const limit = Math.max(0, origLeft - maxExpandX);
      while (x > limit) {
        x--;
        if (colHasInk(x, top, bottom)) whiteStreak = 0;
        else {
          whiteStreak++;
          if (whiteStreak >= GAP_TO_STOP) break;
        }
      }
      left = Math.max(0, x + whiteStreak);
    }

    if (
      colHasInk(right, top, bottom) ||
      colHasInk(Math.max(left, right - 2), top, bottom)
    ) {
      let whiteStreak = 0;
      let x = right;
      const limit = Math.min(imgW - 1, origRight + maxExpandX);
      while (x < limit) {
        x++;
        if (colHasInk(x, top, bottom)) whiteStreak = 0;
        else {
          whiteStreak++;
          if (whiteStreak >= GAP_TO_STOP) break;
        }
      }
      right = Math.min(imgW - 1, x - whiteStreak);
    }
  }

  left = Math.max(0, left - 6);
  top = Math.max(0, top - 5);
  right = Math.min(imgW - 1, right + 6);
  bottom = Math.min(imgH - 1, bottom + 5);

  const width = right - left + 1;
  const height = bottom - top + 1;
  if (width < 20 || height < 20) return null;

  const croppedBuffer = await sharp(pageBuffer)
    .extract({ left, top, width, height })
    .extend({
      top: 6,
      bottom: 6,
      left: 6,
      right: 6,
      background: "#ffffff",
    })
    .resize({ width: 1200, withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer();

  const saved = await saveUploadBuffer(croppedBuffer, {
    prefix: "auto",
    ext: "webp",
  });

  const finalBox: [number, number, number, number] = [
    Math.round((top / imgH) * 1000),
    Math.round((left / imgW) * 1000),
    Math.round((bottom / imgH) * 1000),
    Math.round((right / imgW) * 1000),
  ];

  return { url: saved.url, box: finalBox };
}

async function streamNativeDocWithFallback(
  ai: GoogleGenAI,
  modelCandidates: string[],
  parts: Part[],
  onQuestionCount: (count: number, modelName: string) => void
): Promise<{ data: DocExtraction; modelUsed: string }> {
  let lastErr: unknown = null;

  for (const modelName of modelCandidates) {
    try {
      const fullText = await withRetry(async () => {
        const responseStream = await ai.models.generateContentStream({
          model: modelName,
          contents: [{ role: "user", parts }],
          config: {
            maxOutputTokens: 65536,
            responseMimeType: "application/json",
            responseSchema: DOC_RESPONSE_SCHEMA,
          },
        });

        let acc = "";
        let lastReportedCount = -1;

        for await (const chunk of responseStream) {
          if (!chunk.text) continue;
          acc += chunk.text;

          const count = (acc.match(/"questionType"\s*:/g) ?? []).length;
          if (count > lastReportedCount) {
            lastReportedCount = count;
            onQuestionCount(count, modelName);
          }
        }

        if (!acc.trim()) throw new Error("Respons AI kosong.");
        return acc;
      });

      const cleaned = fullText
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "");
      const data = JSON.parse(cleaned) as DocExtraction;
      return { data, modelUsed: modelName };
    } catch (err) {
      lastErr = err;
      console.warn(
        `[EXTRACT] Native doc model ${modelName} gagal:`,
        err instanceof Error ? err.message : String(err)
      );
      if (!canFallbackModel(err)) throw err;
    }
  }

  throw lastErr;
}

async function callBoxDetectWithFallback(
  ai: GoogleGenAI,
  modelCandidates: string[],
  parts: Part[]
): Promise<Array<{ itemId: number; box: number[] }>> {
  let lastErr: unknown = null;

  for (const modelName of modelCandidates) {
    try {
      const response = await withRetry(() =>
        ai.models.generateContent({
          model: modelName,
          contents: [{ role: "user", parts }],
          config: {
            maxOutputTokens: 2048,
            responseMimeType: "application/json",
            responseSchema: BOX_DETECT_SCHEMA,
          },
        })
      );

      if (!response.text) throw new Error("Respons AI kosong.");

      const parsed = JSON.parse(response.text) as {
        boxes?: Array<{ itemId: number; box: number[] }>;
      };
      return parsed.boxes ?? [];
    } catch (err) {
      lastErr = err;
      console.warn(
        `[EXTRACT] Box detect model ${modelName} gagal:`,
        err instanceof Error ? err.message : String(err)
      );
      if (!canFallbackModel(err)) throw err;
    }
  }

  throw lastErr;
}

function normalizeQuestion(
  q: RawQuestion,
  totalVisualPages: number
): RawQuestion | null {
  const text = String(q.text ?? "").trim();
  const options = Array.isArray(q.options)
    ? q.options
        .map((o) => String(o ?? "").trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  if (!text || options.length < 1) return null;

  const qType: QuestionType =
    q.questionType === "MULTIPLE_CHOICE" || q.questionType === "TRUE_FALSE"
      ? q.questionType
      : "SINGLE_CHOICE";

  if (qType !== "TRUE_FALSE" && options.length < 2) return null;

  const rawIdx =
    typeof q.answerIndex === "number" ? Math.round(q.answerIndex) : 0;
  const clampedIdx = Math.max(0, Math.min(options.length - 1, rawIdx));

  let answerIndex = clampedIdx;
  let answerIndices: number[] = [];
  let trueFalseAnswers: boolean[] = [];

  if (qType === "MULTIPLE_CHOICE") {
    const cleaned = Array.isArray(q.answerIndices)
      ? Array.from(
          new Set(
            q.answerIndices
              .map((n) => Math.round(Number(n)))
              .filter(
                (n) => Number.isInteger(n) && n >= 0 && n < options.length
              )
          )
        ).sort((a, b) => a - b)
      : [];
    answerIndices = cleaned.length > 0 ? cleaned : [clampedIdx];
    answerIndex = answerIndices[0];
  } else if (qType === "TRUE_FALSE") {
    const rawTf = Array.isArray(q.trueFalseAnswers) ? q.trueFalseAnswers : [];
    trueFalseAnswers = Array.from({ length: options.length }, (_, i) =>
      Boolean(rawTf[i])
    );
    answerIndex = 0;
  }

  const needsImage = Boolean(q.needsImage);
  const rawPages: number[] = [];
  if (needsImage) {
    if (Array.isArray(q.imagePages)) {
      for (const p of q.imagePages) {
        const n = Math.round(Number(p));
        if (
          Number.isInteger(n) &&
          n >= 1 &&
          n <= totalVisualPages &&
          !rawPages.includes(n)
        ) {
          rawPages.push(n);
        }
      }
    }
    if (
      rawPages.length === 0 &&
      typeof q.imagePage === "number" &&
      q.imagePage >= 1 &&
      q.imagePage <= totalVisualPages
    ) {
      rawPages.push(Math.round(q.imagePage));
    }
    rawPages.sort((a, b) => a - b);
  }

  return {
    questionType: qType,
    topic: String(q.topic ?? "Umum").trim() || "Umum",
    text,
    options,
    answerIndex,
    answerIndices,
    trueFalseAnswers,
    explanation: String(q.explanation ?? "").trim(),
    needsImage,
    imageHint: String(q.imageHint ?? "").trim(),
    imagePages: rawPages,
    imageParts: rawPages.map((p) => ({ page: p, box: [] })),
    imageUrl: null,
    imageUrls: [],
  };
}

async function createDraftExamRecord(
  userId: string,
  payload: ExamImportPayload
): Promise<{ id: string; code: string }> {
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
    select: { id: true, code: true },
  });
  return exam;
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  void cleanupOldTempUploads();

  const formData = await request.formData();
  const files = formData
    .getAll("files")
    .filter((item): item is File => item instanceof File && item.size > 0);
  const note = String(formData.get("note") ?? "").trim();
  const autoCrop = String(formData.get("autoCrop") ?? "true") !== "false";
  const createDraft = String(formData.get("createDraft") ?? "false") === "true";

  let fileRoles: string[] = [];
  try {
    const rawRoles = formData.get("fileRoles");
    if (typeof rawRoles === "string" && rawRoles.trim()) {
      const parsedRoles = JSON.parse(rawRoles);
      if (Array.isArray(parsedRoles)) {
        fileRoles = parsedRoles.map((r) => String(r));
      }
    }
  } catch {
    fileRoles = [];
  }

  if (files.length === 0) {
    return NextResponse.json(
      { error: "Pilih minimal 1 file foto, PDF, atau Excel soal." },
      { status: 400 }
    );
  }
  if (files.length > MAX_FILES) {
    return NextResponse.json(
      { error: `Maksimal ${MAX_FILES} file dalam sekali proses.` },
      { status: 400 }
    );
  }

  const preparedFiles: Array<{
    name: string;
    kind: "pdf" | "image" | "spreadsheet";
    role: "soal" | "kunci";
    buffer: Buffer;
  }> = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const kind = classifyFile(file);
    if (kind === "unsupported") {
      return NextResponse.json(
        {
          error: `Format "${file.name}" tidak didukung. Gunakan PDF, JPG, PNG, WebP, XLSX, atau CSV.`,
        },
        { status: 400 }
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `Ukuran "${file.name}" melebihi batas 15 MB.` },
        { status: 400 }
      );
    }
    preparedFiles.push({
      name: file.name,
      kind,
      role: fileRoles[i] === "kunci" ? "kunci" : "soal",
      buffer: Buffer.from(await file.arrayBuffer()),
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(JSON.stringify(payload) + "\n"));
      };

      try {
        // JALUR INSTAN 0-TOKEN (Excel Template Resmi)
        if (
          preparedFiles.every(
            (f) => f.kind === "spreadsheet" && f.role === "soal"
          )
        ) {
          send({
            type: "progress",
            percent: 25,
            message: "Membaca struktur file Excel/CSV secara lokal...",
          });

          const parsedSpreadsheets = await Promise.all(
            preparedFiles.map((f) => parseSpreadsheetFile(f.buffer, f.name))
          );

          if (parsedSpreadsheets.every((p) => p.isTemplate)) {
            const first = parsedSpreadsheets[0];
            if (first.isTemplate) {
              const allQuestions = parsedSpreadsheets.flatMap((p) =>
                p.isTemplate ? p.payload.questions : []
              );
              const totalEmbedded = parsedSpreadsheets.reduce(
                (acc, p) => acc + (p.isTemplate ? p.embeddedImageCount : 0),
                0
              );

              const combinedPayload: ExamImportPayload = {
                meta: first.payload.meta,
                questions: allQuestions,
              };

              const validated = examImportSchema.safeParse(combinedPayload);
              if (validated.success) {
                const draftInfo = createDraft
                  ? await createDraftExamRecord(session.userId, validated.data)
                  : null;

                send({
                  type: "progress",
                  percent: 100,
                  message: `Selesai instan (0 token AI)! ${validated.data.questions.length} soal${
                    totalEmbedded > 0 ? ` & ${totalEmbedded} gambar` : ""
                  } terbaca dari template Excel.`,
                });
                send({
                  type: "done",
                  data: validated.data,
                  pageImages: [],
                  imageMeta: validated.data.questions.map(() => ({
                    page: 0,
                    box: [],
                    parts: [],
                  })),
                  draftExamId: draftInfo?.id ?? null,
                  draftCode: draftInfo?.code ?? null,
                  usedAi: false,
                });
                controller.close();
                return;
              }
            }
          }
        }

        // JALUR AI NATIVE
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
          send({
            type: "error",
            error: "GEMINI_API_KEY belum diatur di file .env server.",
          });
          controller.close();
          return;
        }

        send({
          type: "progress",
          percent: 6,
          message: "Menyiapkan seluruh dokumen & halaman untuk dibaca AI...",
        });

        const hiResPages: Buffer[] = [];
        const docParts: Part[] = [];

        for (let i = 0; i < preparedFiles.length; i++) {
          const f = preparedFiles[i];
          const roleTag =
            f.role === "kunci"
              ? " [LAMPIRAN KUNCI JAWABAN / PEMBAHASAN]"
              : " [LEMBAR SOAL]";

          if (f.kind === "pdf") {
            const startPage = hiResPages.length + 1;
            const pdfPages = await pdfToPageBuffers(f.buffer);
            hiResPages.push(...pdfPages);
            const endPage = hiResPages.length;

            docParts.push({
              text:
                startPage === endPage
                  ? `=== FILE ${i + 1}: ${f.name}${roleTag} (HALAMAN ${startPage}) ===`
                  : `=== FILE ${i + 1}: ${f.name}${roleTag} (HALAMAN ${startPage} sampai ${endPage}) ===`,
            });
            docParts.push({
              inlineData: {
                mimeType: "application/pdf",
                data: f.buffer.toString("base64"),
              },
            });
          } else if (f.kind === "image") {
            const pageNum = hiResPages.length + 1;
            const hiResBuf = await sharp(f.buffer)
              .rotate()
              .jpeg({ quality: 90 })
              .toBuffer();
            hiResPages.push(hiResBuf);

            const aiImgBuf = await sharp(hiResBuf)
              .resize({ width: 1600, withoutEnlargement: true })
              .jpeg({ quality: 84 })
              .toBuffer();

            docParts.push({
              text: `=== FILE ${i + 1}: ${f.name}${roleTag} (HALAMAN ${pageNum}) ===`,
            });
            docParts.push({
              inlineData: {
                mimeType: "image/jpeg",
                data: aiImgBuf.toString("base64"),
              },
            });
          } else if (f.kind === "spreadsheet") {
            const parsedSheet = await parseSpreadsheetFile(f.buffer, f.name);
            const sheetText = parsedSheet.isTemplate
              ? JSON.stringify(parsedSheet.payload.questions)
              : parsedSheet.markdownText;

            docParts.push({
              text: `=== FILE ${i + 1}: ${f.name}${roleTag} (DATA TABEL EXCEL/CSV) ===\n${sheetText}`,
            });
          }
        }

        const totalVisualPages = hiResPages.length;
        if (totalVisualPages > MAX_TOTAL_PAGES) {
          send({
            type: "error",
            error: `Total halaman visual (${totalVisualPages}) melebihi batas ${MAX_TOTAL_PAGES} halaman per proses. Bagi menjadi dua unggahan lalu gunakan fitur Tambah Soal.`,
          });
          controller.close();
          return;
        }

        const pageImageUrlsPromise = Promise.all(
          hiResPages.map((buf, idx) => saveTempPagePreview(buf, idx + 1))
        );

        const ai = new GoogleGenAI({ apiKey });
        const primaryModel =
          process.env.GEMINI_MODEL ||
          process.env.GEMINI_SMART_MODEL ||
          "gemini-4-hydrogen";
        const modelOrder = Array.from(
          new Set([primaryModel, "gemini-3.8-flash", "gemini-3.5-flash-lite"])
        );

        send({
          type: "progress",
          percent: 16,
          message: `Membaca ${preparedFiles.length} file (${
            totalVisualPages > 0
              ? `${totalVisualPages} halaman visual`
              : "tabel teks"
          }) secara utuh dengan ${primaryModel}...`,
        });

        const promptParts: Part[] = [
          {
            text: note
              ? `${NATIVE_DOC_PROMPT}\n\nTotal halaman visual: ${totalVisualPages}.\nCatatan tambahan dari guru: ${note}`
              : `${NATIVE_DOC_PROMPT}\n\nTotal halaman visual: ${totalVisualPages}.`,
          },
          ...docParts,
        ];

        const { data: docData, modelUsed } = await streamNativeDocWithFallback(
          ai,
          modelOrder,
          promptParts,
          (count, activeModel) => {
            const pct =
              18 + Math.round(54 * (1 - Math.exp(-Math.max(1, count) / 14)));
            send({
              type: "progress",
              percent: Math.min(72, pct),
              message: `Membaca dokumen utuh (${activeModel})... ${count} soal terbaca`,
            });
          }
        );

        const mergedQuestions = (docData.questions ?? [])
          .map((q) => normalizeQuestion(q, totalVisualPages))
          .filter((q): q is RawQuestion => q !== null);

        if (mergedQuestions.length === 0) {
          send({
            type: "error",
            error: "Tidak ada soal yang berhasil terbaca dari file tersebut.",
          });
          controller.close();
          return;
        }

        send({
          type: "progress",
          percent: 73,
          message: `${mergedQuestions.length} soal terbaca utuh (${modelUsed}).${
            autoCrop && totalVisualPages > 0
              ? " Mendeteksi area gambar..."
              : " Melewati auto-crop AI (mode hemat token)..."
          }`,
        });

        // TAHAP 3 & 4: Deteksi & potong multi-gambar (termasuk lintas halaman)
        if (autoCrop && totalVisualPages > 0) {
          const pageToImgItems = new Map<
            number,
            Array<{
              qIdx: number;
              partIdx: number;
              hint: string;
              snippet: string;
            }>
          >();

          mergedQuestions.forEach((q, qIdx) => {
            if (!q.needsImage || !Array.isArray(q.imageParts)) return;
            q.imageParts.forEach((part, partIdx) => {
              if (part.page >= 1 && part.page <= totalVisualPages) {
                const list = pageToImgItems.get(part.page) ?? [];
                list.push({
                  qIdx,
                  partIdx,
                  hint: q.imageHint || "Gambar/diagram soal",
                  snippet: (q.text ?? "").slice(0, 140),
                });
                pageToImgItems.set(part.page, list);
              }
            });
          });

          const pagesWithImages = Array.from(pageToImgItems.keys()).sort(
            (a, b) => a - b
          );

          if (pagesWithImages.length > 0) {
            let nextPos = 0;
            let donePages = 0;

            async function boxWorker() {
              while (nextPos < pagesWithImages.length) {
                const pageNum = pagesWithImages[nextPos++];
                const items = pageToImgItems.get(pageNum) ?? [];

                const sharpPageBuf = await sharp(hiResPages[pageNum - 1])
                  .resize({ width: 1600, withoutEnlargement: true })
                  .jpeg({ quality: 85 })
                  .toBuffer();

                const itemListText = items
                  .map(
                    (it, i) =>
                      `- itemId ${i}: ${it.hint} (konteks soal: "${it.snippet}")`
                  )
                  .join("\n");

                const parts: Part[] = [
                  {
                    text: `${BOX_DETECT_PROMPT}\n\nDaftar gambar yang harus ditemukan pada HALAMAN ${pageNum}:\n${itemListText}`,
                  },
                  {
                    inlineData: {
                      mimeType: "image/jpeg",
                      data: sharpPageBuf.toString("base64"),
                    },
                  },
                ];

                try {
                  const boxes = await callBoxDetectWithFallback(
                    ai,
                    modelOrder,
                    parts
                  );
                  for (const entry of boxes) {
                    const target = items[entry.itemId];
                    const targetPart =
                      mergedQuestions[target?.qIdx]?.imageParts?.[
                        target?.partIdx
                      ];
                    if (targetPart && isValidBox(entry.box)) {
                      targetPart.box = entry.box;
                    }
                  }
                } catch (boxErr) {
                  console.warn(
                    `[EXTRACT] Deteksi gambar Hal ${pageNum} gagal:`,
                    boxErr
                  );
                } finally {
                  donePages++;
                  const pct =
                    74 + Math.round((donePages / pagesWithImages.length) * 16);
                  send({
                    type: "progress",
                    percent: pct,
                    message: `Deteksi area gambar Hal ${pageNum} selesai (${donePages}/${pagesWithImages.length})`,
                  });
                }
              }
            }

            await Promise.all(
              Array.from(
                { length: Math.min(BOX_CONCURRENCY, pagesWithImages.length) },
                () => boxWorker()
              )
            );
          }

          const cropJobs: Array<{ qIdx: number; partIdx: number }> = [];
          mergedQuestions.forEach((q, qIdx) => {
            if (!q.needsImage || !Array.isArray(q.imageParts)) return;
            q.imageParts.forEach((part, partIdx) => {
              if (
                part.page >= 1 &&
                part.page <= hiResPages.length &&
                isValidBox(part.box)
              ) {
                cropJobs.push({ qIdx, partIdx });
              }
            });
          });

          if (cropJobs.length > 0) {
            send({
              type: "progress",
              percent: 91,
              message: `Memotong ${cropJobs.length} gambar soal otomatis...`,
            });

            await Promise.all(
              cropJobs.map(async ({ qIdx, partIdx }) => {
                const part = mergedQuestions[qIdx].imageParts?.[partIdx];
                if (!part) return;
                try {
                  const cropped = await autoCropAndSave(
                    hiResPages[part.page - 1],
                    part.box
                  );
                  if (cropped) {
                    part.url = cropped.url;
                    part.box = cropped.box;
                  }
                } catch (cropErr) {
                  console.error("AUTO_CROP_ERROR:", cropErr);
                }
              })
            );

            // Susun imageUrls sesuai urutan halaman asli
            for (const q of mergedQuestions) {
              const urls = (q.imageParts ?? [])
                .map((p) => p.url)
                .filter((u): u is string => Boolean(u));
              q.imageUrls = urls;
              q.imageUrl = urls[0] ?? null;
            }
          }
        }

        // TAHAP 5: Validasi final & simpan DRAFT
        send({
          type: "progress",
          percent: 96,
          message: "Memvalidasi struktur seluruh soal...",
        });

        const rawMeta = docData.meta ?? {};
        const finalMeta = {
          title:
            typeof rawMeta.title === "string" && rawMeta.title.trim()
              ? rawMeta.title.trim()
              : "Paket Ujian CBT",
          subject:
            typeof rawMeta.subject === "string" && rawMeta.subject.trim()
              ? rawMeta.subject.trim()
              : "Umum",
          level:
            typeof rawMeta.level === "string" && rawMeta.level.trim()
              ? rawMeta.level.trim()
              : "Umum",
          durationMinutes:
            typeof rawMeta.durationMinutes === "number" &&
            rawMeta.durationMinutes > 0
              ? Math.round(rawMeta.durationMinutes)
              : 60,
          passingGrade:
            typeof rawMeta.passingGrade === "number" &&
            rawMeta.passingGrade >= 0 &&
            rawMeta.passingGrade <= 100
              ? Math.round(rawMeta.passingGrade)
              : 75,
          allowShuffle:
            typeof rawMeta.allowShuffle === "boolean"
              ? rawMeta.allowShuffle
              : true,
          showDiscussion:
            typeof rawMeta.showDiscussion === "boolean"
              ? rawMeta.showDiscussion
              : true,
          mode: "PRACTICE" as const,
        };

        const validated = examImportSchema.safeParse({
          meta: finalMeta,
          questions: mergedQuestions,
        });

        if (!validated.success) {
          send({
            type: "error",
            error: "Hasil ekstraksi belum lengkap.",
            details: validated.error.issues.map(
              (i) => `${i.path.join(".")}: ${i.message}`
            ),
          });
          controller.close();
          return;
        }

        const pageImageUrls = await pageImageUrlsPromise;
        const draftInfo = createDraft
          ? await createDraftExamRecord(session.userId, validated.data)
          : null;

        send({
          type: "progress",
          percent: 100,
          message: `Selesai! ${validated.data.questions.length} soal siap diperiksa.`,
        });
        send({
          type: "done",
          data: validated.data,
          pageImages: pageImageUrls,
          imageMeta: mergedQuestions.map((q) => {
            const parts = (q.imageParts ?? []).map((p) => ({
              page: p.page,
              box: p.box,
            }));
            return {
              page: parts[0]?.page ?? 0,
              box: parts[0]?.box ?? [],
              parts,
            };
          }),
          draftExamId: draftInfo?.id ?? null,
          draftCode: draftInfo?.code ?? null,
          usedAi: true,
        });
      } catch (err) {
        console.error("EXTRACT_STREAM_ERROR:", err);
        const message = err instanceof Error ? err.message : String(err);

        if (message.includes("ENOENT") && message.includes("pdftoppm")) {
          send({
            type: "error",
            error:
              "Utilitas pdftoppm belum terpasang di server. Jalankan: sudo pacman -S poppler",
          });
        } else if (
          message.includes("429") ||
          message.toLowerCase().includes("quota")
        ) {
          send({
            type: "error",
            error:
              "Kuota gratis Gemini API sedang penuh sementara. Tunggu 1 menit lalu coba ulang.",
          });
        } else if (
          message.includes("503") ||
          message.includes("UNAVAILABLE") ||
          message.toLowerCase().includes("high demand")
        ) {
          send({
            type: "error",
            error:
              "Server AI sedang padat sementara. Tunggu sekitar 15–30 detik lalu coba ulang.",
          });
        } else {
          send({
            type: "error",
            error: "Gagal mengekstrak soal otomatis.",
            details: [message],
          });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
