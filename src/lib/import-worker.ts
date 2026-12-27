import { GoogleGenAI, Type } from "@google/genai";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { execFile } from "child_process";
import { promisify } from "util";
import { access, mkdtemp, readdir, readFile, rm } from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import {
  examImportSchema,
  type ExamImportPayload,
  type QuestionInput,
  type QuestionType,
} from "@/lib/exam-schema";
import { parseSpreadsheetFile } from "@/lib/excel-parser";
import { serializeQuestionForDb } from "@/lib/question-utils";
import {
  buildOfficialKeyLookup,
  deserializeAnswerKeyEnvelope,
  formatDisplayAnswerKey,
  mergeStructuredKeyEntries,
  normalizeSourceNumber,
  reconcileQuestionAnswer,
  serializeAnswerKeyEnvelope,
  type StructuredAnswerKeyEntry,
} from "@/lib/answer-key-utils";
import {
  cleanupOldTempUploads,
  removeJobDir,
  saveUploadBuffer,
  UPLOAD_DIR,
} from "@/lib/upload-storage";

// Kunci konfigurasi Sharp hemat RAM untuk server 2 GB
sharp.cache(false);
sharp.concurrency(1);

const execFileAsync = promisify(execFile);

export const MAX_IMPORT_PAGES = 100;
export const CHUNK_STEP_PAGES = 5;
const AI_CONCURRENCY = 2;
const PDF_RENDER_DPI = 150;
const AI_IMAGE_MAX_WIDTH = 1600;
const PREVIEW_IMAGE_MAX_WIDTH = 1200;
const MAX_CHUNK_RETRIES = 3;
const GEMINI_CALL_TIMEOUT_MS = 120_000; // 120 detik per panggilan chunk 5 halaman
const STALE_CHUNK_MS = 5 * 60 * 1000; // 5 menit recovery jika container restart
const AI_TEMPERATURE = 0.1;

export interface ManifestFile {
  index: number;
  name: string;
  kind: "pdf" | "image" | "spreadsheet";
  role: "soal" | "kunci";
  storedPath: string; // relatif terhadap UPLOAD_DIR, misal "jobs/<jobId>/0-file.pdf"
  pageCount: number;
  startGlobalPage: number; // 1-based untuk file visual soal, 0 jika kunci/spreadsheet
  endGlobalPage: number;
}

export interface ChunkPlan {
  chunkIndex: number;
  label: string;
  startPage: number;
  endPage: number;
  overlapPage: number | null;
}

export interface ImagePartEntry {
  page: number;
  box: number[];
  url?: string;
}

export interface StoredChunkQuestion {
  sourceNumber: string;
  questionType: QuestionType;
  topic: string;
  text: string;
  options: string[];
  answerIndex: number;
  answerIndices: number[];
  trueFalseAnswers: boolean[];
  explanation: string;
  needsImage: boolean;
  imageHint: string;
  imageUrl: string | null;
  imageUrls: string[];
  imageParts: ImagePartEntry[];
}

export interface StoredChunkResult {
  meta?: Record<string, unknown>;
  questions: StoredChunkQuestion[];
  embeddedAnswerKeys?: StructuredAnswerKeyEntry[];
}

export interface MergedJobResult {
  data: ExamImportPayload;
  pageImages: string[];
  imageMeta: Array<{
    page: number;
    box: number[];
    parts: Array<{ page: number; box: number[] }>;
  }>;
  draftExamId: string | null;
  draftCode: string | null;
  usedAi: boolean;
}

class AsyncSemaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

// Semaphore tunggal untuk semua operasi CPU/RAM berat (pdftoppm & sharp)
const cpuRamSemaphore = new AsyncSemaphore(1);

const CHUNK_DOC_PROMPT = `Kamu adalah ahli pembuat bank soal CBT berpresisi tinggi sekaligus spesialis deteksi area gambar (bounding box).
Tugasmu mengekstrak SELURUH soal dari gambar halaman yang diberikan menjadi data JSON terstruktur yang bersih, lengkap, dan akurat.

ATURAN KLASIFIKASI 3 TIPE SOAL ("questionType"):
1. "SINGLE_CHOICE" (Pilihan Ganda Tunggal — 1 jawaban benar):
  - Masukkan teks pilihan jawaban ke "options" (hapus awalan huruf A., B., C., D., E. serta hapus tanda kunci seperti *, ✓, atau cetak tebal penanda kunci).
  - Isi "answerLetters" dengan tepat 1 huruf kapital kunci jawaban (misal ["B"]).
  - Isi "answerIndex" dengan indeks 0-based (0=A, 1=B, 2=C, 3=D, 4=E). WAJIB cocok dengan "answerLetters"!
  - Set "answerIndices": [], "trueFalseAnswers": [].
2. "MULTIPLE_CHOICE" (Pilihan Ganda Kompleks — "Jawaban benar lebih dari satu", kotak centang):
  - Masukkan setiap pernyataan/opsi kotak centang ke array "options" (hapus tanda centang/kunci di teks opsi).
  - Isi "answerLetters" dengan SEMUA huruf opsi yang benar (misal ["A", "C"] untuk pernyataan ke-1 dan ke-3).
  - Isi "answerIndices" dengan SEMUA indeks 0-based pernyataan yang benar, urut naik (misal [0, 2] untuk pernyataan ke-1 dan ke-3). WAJIB cocok dengan "answerLetters"!
  - Set "answerIndex" ke elemen pertama "answerIndices" dan "trueFalseAnswers": [].
3. "TRUE_FALSE" (Tabel Benar/Salah, Sesuai/Tidak Sesuai, atau Ya/Tidak per pernyataan):
  - Di "text", tulis HANYA teks pengantar/pertanyaan soalnya saja — JANGAN tulis ulang tabel Benar/Salah di dalam "text".
  - Masukkan setiap baris pernyataan ke array "options".
  - Isi "trueFalseAnswers" berupa array boolean (true=Benar/Sesuai/Ya, false=Salah/Tidak Sesuai/Tidak) dengan jumlah elemen SAMA PERSIS dengan jumlah "options".
  - Set "answerLetters": [], "answerIndex": 0, "answerIndices": [].

ATURAN PRIORITAS KUNCI JAWABAN (SANGAT KRUSIAL — WAJIB DIPATUHI):
1. PRIORITAS 1 — KUNCI JAWABAN RESMI TERLAMPIR:
   Jika di bagian bawah prompt ini disediakan daftar "KUNCI JAWABAN RESMI", kamu WAJIB mengikuti kunci tersebut 100% sesuai nomor soalnya ("sourceNumber"). DILARANG mengubah atau membantah kunci resmi tersebut; tulis "explanation" untuk menjelaskan konsep di balik kunci resmi tersebut.
2. PRIORITAS 2 — KUNCI JAWABAN YANG SUDAH ADA DI LEMBAR SOAL:
   Periksa dengan teliti apakah pada soal itu sendiri SUDAH ada kunci jawaban yang tertulis atau ditandai secara visual:
   - Tertulis eksplisit: "Kunci: B", "Jawaban: C", "Kunci Jawaban: A, C", "Jawaban: B, S, B", atau blok "Pembahasan: ...".
   - Ditandai secara visual pada opsi/tabel: salah satu opsi dicetak **tebal (bold)** berbeda dari opsi lain, digarisbawahi, diberi warna/stabilo (highlight kuning/hijau/merah), diberi tanda bintang (*), centang (✓/✔/√), huruf opsi dilingkari/disilang, kotak centang sudah terisi (☑/✓), atau kolom Benar/Salah pada tabel sudah dicentang (✓/V/X).
   Jika ditemukan kunci pada lembar soal:
   - Set "hasDocumentKey": true dan salin persis kunci yang terlihat ke "documentKeyRaw" (contoh: "B", "A, C", atau "Benar, Salah, Benar").
   - WAJIB ikuti kunci dokumen tersebut 100% pada "answerLetters", "answerIndex", "answerIndices", dan "trueFalseAnswers" (JANGAN ganti dengan jawaban lain!).
   - BERSIHKAN teks "Kunci: ...", "Jawaban: ...", "Pembahasan: ...", tanda bintang/centang penanda kunci agar TIDAK bocor di dalam "text" maupun "options".
3. PRIORITAS 3 — HALAMAN / TABEL "KUNCI JAWABAN" TERPISAH DI DALAM DOKUMEN:
   Jika pada halaman yang diberikan terdapat bagian/tabel daftar "KUNCI JAWABAN" (misal "1. B  2. D  3. A, C ..."):
   - JANGAN ubah baris-baris tabel kunci jawaban tersebut menjadi soal palsu di array "questions".
   - Ekstrak SELURUH pasangan nomor & kunci tersebut ke array "embeddedAnswerKeys".
4. PRIORITAS 4 — TIDAK ADA KUNCI JAWABAN DI DOKUMEN:
   - Set "hasDocumentKey": false, "documentKeyRaw": "".
   - Lakukan analisis mendalam dan teliti terlebih dahulu di field "explanation" (identifikasi setiap label gambar, lakukan hitungan langkah demi langkah, evaluasi tiap opsi) SEBELUM menetapkan "answerLetters", "answerIndex", "answerIndices", dan "trueFalseAnswers".
   - PASTIKAN 100% tidak ada kontradiksi antara kesimpulan di "explanation" dengan "answerLetters" / "answerIndex" / "answerIndices" / "trueFalseAnswers"!

ATURAN UMUM EKSTRAKSI:
- Isi "sourceNumber" dengan nomor soal asli pada dokumen (misal "1", "12", "45"), atau "" jika tidak bernomor.
- Baca halaman-halaman yang diberikan secara berurutan. Gabungkan secara utuh soal yang teks, gambar, atau opsinya bersambung ke halaman berikutnya.
- Untuk teks bacaan bersama (misal "Teks berikut untuk soal nomor 3-5"), salin teks bacaan tersebut ke masing-masing soal terkait agar mandiri saat diacak.
- Untuk tabel data informasi di dalam stimulus soal (bukan tabel jawaban Benar/Salah), tulis rapi sebagai tabel Markdown di dalam "text".
- Tulis rumus matematika/fisika/kimia dalam format LaTeX inline ($...$).
- Tulis "explanation" SEDETAIL MUNGKIN dan terstruktur layaknya penjelasan guru privat agar siswa yang salah bisa langsung paham sepenuhnya (DILARANG menyingkat hanya 1-3 kalimat). Gunakan pemisah baris (\\n), penebalan **...**, daftar poin (- ), dan LaTeX ($...$ / $$...$$) dengan struktur lengkap berikut:
  a. **Konsep Inti:** Jelaskan teori, hukum, atau prinsip dasar yang diujikan pada soal.
  b. **Identifikasi Gambar/Data (jika ada):** Jika soal merujuk pada gambar, diagram, grafik, atau panel berlabel (misal (1)-(4), (I)-(IV), K/L/M, P/Q/R/S), identifikasi dan jelaskan arti/nama SETIAP label satu per satu secara lengkap sebelum menyimpulkan.
  c. **Langkah Penyelesaian (jika soal hitungan/eksakta):** Tuliskan bertahap mulai dari Diketahui, Ditanya, Rumus, hingga perhitungan lengkap langkah demi langkah tanpa ada yang dilompati.
  d. **Analisis Setiap Opsi / Pernyataan:**
     - Untuk SINGLE_CHOICE: Jelaskan secara mendalam alasan kunci jawaban benar, lalu bedah singkat mengapa MASING-MASING opsi pengecoh lainnya salah.
     - Untuk MULTIPLE_CHOICE: Evaluasi SETIAP opsi/pernyataan satu per satu (sebutkan Benar atau Salah beserta alasannya), lalu simpulkan seluruh pernyataan yang benar.
     - Untuk TRUE_FALSE: Bahas SETIAP pernyataan secara berurutan (Pernyataan 1, 2, 3, dst.), sebutkan status **Benar** atau **Salah**, jelaskan alasannya, dan berikan perbaikan konsep yang tepat untuk pernyataan yang Salah.
  e. **Kesimpulan:** Tutup dengan 1 kalimat penegasan jawaban akhir yang tepat (untuk SINGLE_CHOICE sebutkan huruf opsinya, misal "Opsi B"; untuk TRUE_FALSE sebutkan urutan Benar/Salah-nya secara eksplisit).

ATURAN PENANDAAN GAMBAR & BOUNDING BOX SEKALIGUS:
- Jika soal merujuk pada gambar, foto, ilustrasi, diagram, grafik, peta, teka-teki silang, atau panel visual:
  1. Set "needsImage": true.
  2. Isi "imageHint" dengan deskripsi spesifik visualnya.
  3. Isi "imagePages" berupa array nomor halaman ASLI (sesuai label "=== HALAMAN N ===" yang diberikan di atas tiap gambar).
  4. Isi "imageRegions" berupa array objek { "page": <nomor halaman N sesuai label>, "box": [ymin, xmin, ymax, xmax] } dengan koordinat integer skala 0 sampai 1000:
     - JANGAN PERNAH MEMOTONG GAMBAR: sertakan 100% area ilustrasi, bingkai, panah, sumbu grafik, dan seluruh label penunjuk. Sisakan ruang putih aman sekitar 10-15 unit skala 0-1000 di sekeliling gambar.
     - JANGAN SERTAKAN teks kalimat soal di luar gambar, nomor soal di margin kiri, atau opsi jawaban.
     - Jika gambar terpecah lintas halaman, buat 1 entri per halaman di "imageRegions".
- Jika soal hanya teks murni: set "needsImage": false, "imageHint": "", "imagePages": [], "imageRegions": [].`;

const ANSWER_KEY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    entries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceNumber: { type: Type.STRING },
          questionType: {
            type: Type.STRING,
            enum: ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE", "UNKNOWN"],
          },
          rawKey: { type: Type.STRING },
          answerLetters: { type: Type.ARRAY, items: { type: Type.STRING } },
          trueFalseAnswers: {
            type: Type.ARRAY,
            items: { type: Type.BOOLEAN },
          },
          note: { type: Type.STRING },
        },
        required: [
          "sourceNumber",
          "questionType",
          "rawKey",
          "answerLetters",
          "trueFalseAnswers",
          "note",
        ],
      },
    },
  },
  required: ["entries"],
};

const CHUNK_RESPONSE_SCHEMA = {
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
          sourceNumber: { type: Type.STRING },
          questionType: {
            type: Type.STRING,
            enum: ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"],
          },
          topic: { type: Type.STRING },
          text: { type: Type.STRING },
          options: { type: Type.ARRAY, items: { type: Type.STRING } },
          hasDocumentKey: { type: Type.BOOLEAN },
          documentKeyRaw: { type: Type.STRING },
          explanation: { type: Type.STRING },
          answerLetters: { type: Type.ARRAY, items: { type: Type.STRING } },
          answerIndex: { type: Type.INTEGER },
          answerIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          trueFalseAnswers: {
            type: Type.ARRAY,
            items: { type: Type.BOOLEAN },
          },
          needsImage: { type: Type.BOOLEAN },
          imageHint: { type: Type.STRING },
          imagePages: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          imageRegions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                page: { type: Type.INTEGER },
                box: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              required: ["page", "box"],
            },
          },
        },
        required: [
          "sourceNumber",
          "questionType",
          "topic",
          "text",
          "options",
          "hasDocumentKey",
          "documentKeyRaw",
          "explanation",
          "answerLetters",
          "answerIndex",
          "answerIndices",
          "trueFalseAnswers",
          "needsImage",
          "imageHint",
          "imagePages",
          "imageRegions",
        ],
      },
    },
    embeddedAnswerKeys: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceNumber: { type: Type.STRING },
          questionType: {
            type: Type.STRING,
            enum: ["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE", "UNKNOWN"],
          },
          rawKey: { type: Type.STRING },
          answerLetters: { type: Type.ARRAY, items: { type: Type.STRING } },
          trueFalseAnswers: {
            type: Type.ARRAY,
            items: { type: Type.BOOLEAN },
          },
          note: { type: Type.STRING },
        },
        required: [
          "sourceNumber",
          "questionType",
          "rawKey",
          "answerLetters",
          "trueFalseAnswers",
          "note",
        ],
      },
    },
  },
  required: ["meta", "questions", "embeddedAnswerKeys"],
};

type Part =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

type RawChunkQuestion = {
  sourceNumber?: string;
  questionType?: string;
  topic?: string;
  text?: string;
  options?: string[];
  hasDocumentKey?: boolean;
  documentKeyRaw?: string;
  explanation?: string;
  answerLetters?: string[];
  answerIndex?: number;
  answerIndices?: number[];
  trueFalseAnswers?: boolean[];
  needsImage?: boolean;
  imageHint?: string;
  imagePages?: number[];
  imageRegions?: Array<{ page?: number; box?: number[] }>;
};

export function planChunksForPages(totalPages: number): ChunkPlan[] {
  if (totalPages <= 0) {
    return [
      {
        chunkIndex: 0,
        label: "Tabel Excel/CSV",
        startPage: 0,
        endPage: 0,
        overlapPage: null,
      },
    ];
  }

  const plans: ChunkPlan[] = [];
  const firstEnd = Math.min(CHUNK_STEP_PAGES, totalPages);
  plans.push({
    chunkIndex: 0,
    label: firstEnd === 1 ? "Hal. 1" : `Hal. 1–${firstEnd}`,
    startPage: 1,
    endPage: firstEnd,
    overlapPage: null,
  });

  let prevEnd = firstEnd;
  let idx = 1;
  while (prevEnd < totalPages) {
    const nextStartDisplay = prevEnd + 1;
    const nextEnd = Math.min(prevEnd + CHUNK_STEP_PAGES, totalPages);
    plans.push({
      chunkIndex: idx,
      label:
        nextStartDisplay === nextEnd
          ? `Hal. ${nextEnd}`
          : `Hal. ${nextStartDisplay}–${nextEnd}`,
      startPage: prevEnd, // sertakan 1 halaman overlap sebagai konteks batas
      endPage: nextEnd,
      overlapPage: prevEnd,
    });
    prevEnd = nextEnd;
    idx++;
  }

  return plans;
}

function getModelOrder(): string[] {
  const fastModel = process.env.GEMINI_FAST_MODEL || "gemini-3.8-flash";
  const smartModel = process.env.GEMINI_SMART_MODEL || "gemini-4-hydrogen";
  return Array.from(new Set([fastModel, smartModel, "gemini-3.5-flash-lite"]));
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("503") ||
    msg.includes("500") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    lower.includes("high demand") ||
    lower.includes("quota") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("fetch failed") ||
    lower.includes("service unavailable")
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout (${Math.round(ms / 1000)} dtk) saat ${label}.`));
    }, ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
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

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function autoCropFromFile(
  pageFilePath: string,
  box: number[]
): Promise<{ url: string; box: [number, number, number, number] } | null> {
  if (!isValidBox(box)) return null;

  const [rawYmin, rawXmin, rawYmax, rawXmax] = box;

  const { data: gray, info } = await sharp(pageFilePath)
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

  const padX = Math.max(10, Math.round(imgW * 0.015));
  const padY = Math.max(10, Math.round(imgH * 0.015));
  left = Math.max(0, left - padX);
  top = Math.max(0, top - padY);
  right = Math.min(imgW - 1, right + padX);
  bottom = Math.min(imgH - 1, bottom + padY);

  const width = right - left + 1;
  const height = bottom - top + 1;
  if (width < 20 || height < 20) return null;

  const croppedBuffer = await sharp(pageFilePath)
    .extract({ left, top, width, height })
    .extend({
      top: 6,
      bottom: 6,
      left: 6,
      right: 6,
      background: "#ffffff",
    })
    .resize({ width: 1200, withoutEnlargement: true })
    .webp({ quality: 86 })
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

function normalizeChunkQuestion(
  q: RawChunkQuestion,
  validStartPage: number,
  validEndPage: number,
  officialKeyLookup?: Map<string, StructuredAnswerKeyEntry>
): StoredChunkQuestion | null {
  const text = String(q.text ?? "").trim();
  const options = Array.isArray(q.options)
    ? q.options
        .map((o) => String(o ?? "").trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  if (!text || options.length < 1) return null;

  const initialType: QuestionType =
    q.questionType === "MULTIPLE_CHOICE" || q.questionType === "TRUE_FALSE"
      ? q.questionType
      : "SINGLE_CHOICE";

  if (initialType !== "TRUE_FALSE" && options.length < 2) return null;

  const sourceNumber = normalizeSourceNumber(q.sourceNumber);
  const officialKey =
    sourceNumber && officialKeyLookup
      ? officialKeyLookup.get(sourceNumber) ?? null
      : null;

  const explanation = String(q.explanation ?? "").trim();
  const reconciled = reconcileQuestionAnswer({
    questionType: initialType,
    options,
    answerIndex: q.answerIndex,
    answerIndices: q.answerIndices,
    trueFalseAnswers: q.trueFalseAnswers,
    answerLetters: q.answerLetters,
    hasDocumentKey: Boolean(q.hasDocumentKey),
    documentKeyRaw: String(q.documentKeyRaw ?? ""),
    explanation,
    officialKey,
  });

  const qType = reconciled.questionType;
  if (qType !== "TRUE_FALSE" && options.length < 2) return null;

  const needsImage = Boolean(q.needsImage);
  const imageParts: ImagePartEntry[] = [];
  const seenPages = new Set<number>();

  const isPageInRange = (p: number) =>
    validStartPage > 0 &&
    Number.isInteger(p) &&
    p >= validStartPage &&
    p <= validEndPage;

  if (needsImage) {
    if (Array.isArray(q.imageRegions)) {
      for (const reg of q.imageRegions) {
        const p = Math.round(Number(reg?.page));
        if (isPageInRange(p)) {
          const validBox = isValidBox(reg?.box) ? reg.box : [];
          imageParts.push({ page: p, box: validBox });
          seenPages.add(p);
        }
      }
    }

    if (Array.isArray(q.imagePages)) {
      for (const pRaw of q.imagePages) {
        const p = Math.round(Number(pRaw));
        if (isPageInRange(p) && !seenPages.has(p)) {
          seenPages.add(p);
          imageParts.push({ page: p, box: [] });
        }
      }
    }

    imageParts.sort((a, b) => a.page - b.page);
  }

  return {
    sourceNumber,
    questionType: qType,
    topic: String(q.topic ?? "Umum").trim() || "Umum",
    text,
    options,
    answerIndex: reconciled.answerIndex,
    answerIndices: reconciled.answerIndices,
    trueFalseAnswers: reconciled.trueFalseAnswers,
    explanation,
    needsImage,
    imageHint: String(q.imageHint ?? "").trim(),
    imageUrl: null,
    imageUrls: [],
    imageParts,
  };
}

function normalizeEmbeddedKeys(raw: unknown): StructuredAnswerKeyEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: StructuredAnswerKeyEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const sourceNumber = normalizeSourceNumber(obj.sourceNumber);
    if (!sourceNumber) continue;
    const rawType = String(obj.questionType ?? "UNKNOWN");
    const questionType =
      rawType === "SINGLE_CHOICE" ||
      rawType === "MULTIPLE_CHOICE" ||
      rawType === "TRUE_FALSE"
        ? rawType
        : "UNKNOWN";
    entries.push({
      sourceNumber,
      questionType,
      rawKey: String(obj.rawKey ?? "").trim(),
      answerLetters: Array.isArray(obj.answerLetters)
        ? obj.answerLetters.map((l) => String(l ?? "").trim().toUpperCase())
        : undefined,
      trueFalseAnswers: Array.isArray(obj.trueFalseAnswers)
        ? obj.trueFalseAnswers.map(Boolean)
        : undefined,
      note: String(obj.note ?? "").trim() || undefined,
    });
  }
  return mergeStructuredKeyEntries([], entries);
}

async function renderPdfRangeToJpegs(
  pdfPath: string,
  firstPage: number,
  lastPage: number,
  outDir: string,
  prefix: string
): Promise<string[]> {
  const outPrefix = path.join(outDir, prefix);
  await execFileAsync("pdftoppm", [
    "-jpeg",
    "-r",
    String(PDF_RENDER_DPI),
    "-f",
    String(firstPage),
    "-l",
    String(lastPage),
    pdfPath,
    outPrefix,
  ]);

  const files = (await readdir(outDir))
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(".jpg"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  return files.map((f) => path.join(outDir, f));
}

async function detectEmbeddedKeyPagesInSoalPdfs(
  soalPdfFiles: ManifestFile[]
): Promise<Array<{ file: ManifestFile; pages: number[] }>> {
  const detected: Array<{ file: ManifestFile; pages: number[] }> = [];

  for (const f of soalPdfFiles) {
    if (f.kind !== "pdf" || f.pageCount <= 1) continue;
    const absPath = path.join(UPLOAD_DIR, f.storedPath);
    try {
      const { stdout } = await execFileAsync("pdftotext", [absPath, "-"], {
        maxBuffer: 15 * 1024 * 1024,
      });
      if (!stdout || !stdout.trim()) continue;

      const rawPages = stdout.split("\f");
      const matchedPages: number[] = [];

      for (let i = 0; i < Math.min(rawPages.length, f.pageCount); i++) {
        const pageText = rawPages[i].trim();
        if (pageText.length < 20) continue;

        const hasKeyHeading =
          /\b(?:kunci\s+jawaban|kunci\s*(?:&|dan)\s*pembahasan|daftar\s+kunci|pedoman\s+penskoran|answer\s+key)\b/i.test(
            pageText
          );
        const keyLineMatches = pageText.match(
          /(?:^|\n)\s*(?:no\.?\s*)?\d{1,3}\s*[.):\-]\s*(?:[A-H](?:\s*[,;&/]\s*[A-H])*|(?:benar|salah|sesuai|tidak\s+sesuai|b|s)(?:\s*[,;/\-]\s*(?:benar|salah|sesuai|tidak\s+sesuai|b|s))+)\b/gim
        );
        const optionBlockMatches = pageText.match(
          /(?:^|\n)\s*[A-D]\.\s+\S.{8,}/gm
        );

        const looksLikeStandaloneKeyPage =
          hasKeyHeading ||
          ((keyLineMatches?.length ?? 0) >= 6 &&
            (optionBlockMatches?.length ?? 0) < 4);

        if (looksLikeStandaloneKeyPage) {
          matchedPages.push(i + 1);
        }
      }

      if (matchedPages.length > 0) {
        detected.push({ file: f, pages: matchedPages.slice(0, 15) });
      }
    } catch {
      // pdftotext gagal atau tidak tersedia; abaikan dan serahkan ke embeddedAnswerKeys per chunk
    }
  }

  return detected;
}

const KEY_EXTRACTOR_PROMPT = `Kamu adalah ekstraktor KUNCI JAWABAN presisi tinggi.
Tugasmu mengekstrak SELURUH kunci jawaban dari lampiran berikut ke format JSON terstruktur per nomor soal.

ATURAN WAJIB:
- "sourceNumber": nomor soal asli (misal "1", "2", "15", "30").
- "rawKey": salin persis teks kuncinya (misal "B", "A, C", "B, S, B", "Benar, Salah, Benar", "Sesuai, Tidak Sesuai, Sesuai").
- "questionType":
  * "SINGLE_CHOICE" jika 1 huruf opsi (A/B/C/D/E). Isi "answerLetters": ["B"], "trueFalseAnswers": [].
  * "MULTIPLE_CHOICE" jika >1 jawaban benar (misal A, C atau pernyataan 1 dan 3 -> konversi nomor 1=A, 2=B, 3=C, 4=D, dst.). Isi "answerLetters": ["A", "C"], "trueFalseAnswers": [].
  * "TRUE_FALSE" jika urutan Benar/Salah atau Sesuai/Tidak Sesuai atau Ya/Tidak. Isi "trueFalseAnswers": [true, false, true], "answerLetters": [].
  * "UNKNOWN" hanya jika benar-benar tidak jelas.
- "note": ringkasan pembahasan singkat jika tersedia pada lampiran kunci, atau "" jika hanya daftar kunci.
- JANGAN lewatkan satu nomor pun. JANGAN ubah atau koreksi kunci resmi — salin 100% sesuai dokumen.`;

async function callGeminiAnswerKeyBatch(
  ai: GoogleGenAI,
  batchParts: Part[],
  label: string
): Promise<StructuredAnswerKeyEntry[]> {
  const models = getModelOrder();
  for (const modelName of models) {
    try {
      const resp = await withTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: [
            {
              role: "user",
              parts: [{ text: KEY_EXTRACTOR_PROMPT }, ...batchParts],
            },
          ],
          config: {
            temperature: AI_TEMPERATURE,
            maxOutputTokens: 16384,
            responseMimeType: "application/json",
            responseSchema: ANSWER_KEY_RESPONSE_SCHEMA,
          },
        }),
        GEMINI_CALL_TIMEOUT_MS,
        `ekstrak kunci ${label} (${modelName})`
      );
      const text = (resp.text ?? "").trim();
      if (!text) continue;
      const cleaned = text
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "");
      const parsed = JSON.parse(cleaned) as { entries?: unknown };
      const normalized = normalizeEmbeddedKeys(parsed.entries);
      if (normalized.length > 0) return normalized;
    } catch (err) {
      console.warn(
        `[IMPORT_WORKER] Ekstrak kunci ${label} model ${modelName} gagal:`,
        err instanceof Error ? err.message : String(err)
      );
      if (!canFallbackModel(err)) throw err;
    }
  }
  return [];
}

async function extractAnswerKeyOnce(
  ai: GoogleGenAI,
  kunciFiles: ManifestFile[],
  embeddedSoalKeyPages: Array<{ file: ManifestFile; pages: number[] }> = []
): Promise<string> {
  if (kunciFiles.length === 0 && embeddedSoalKeyPages.length === 0) return "";

  const MAX_KEY_PAGES = 40;
  const BATCH_VISUAL_SIZE = 10;
  const textParts: Part[] = [];
  const visualItems: Array<{ label: string; jpegBuf: Buffer }> = [];

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cbt-key-"));
  try {
    for (const f of kunciFiles) {
      const absPath = path.join(UPLOAD_DIR, f.storedPath);
      if (f.kind === "spreadsheet") {
        const buf = await readFile(absPath);
        const parsed = await parseSpreadsheetFile(buf, f.name);
        const txt = parsed.isTemplate
          ? JSON.stringify(parsed.payload.questions)
          : parsed.markdownText;
        if (txt) {
          textParts.push({ text: `=== KUNCI (${f.name}) ===\n${txt}` });
        }
      } else if (f.kind === "pdf") {
        const remaining = MAX_KEY_PAGES - visualItems.length;
        if (remaining <= 0) continue;
        const pageEnd = Math.min(f.pageCount || remaining, remaining);
        const rendered = await cpuRamSemaphore.run(() =>
          renderPdfRangeToJpegs(absPath, 1, pageEnd, tmpDir, `k${f.index}`)
        );
        for (let i = 0; i < rendered.length; i++) {
          const aiBuf = await cpuRamSemaphore.run(() =>
            sharp(rendered[i])
              .resize({ width: AI_IMAGE_MAX_WIDTH, withoutEnlargement: true })
              .jpeg({ quality: 86 })
              .toBuffer()
          );
          visualItems.push({
            label: `=== HALAMAN KUNCI ${i + 1} (${f.name}) ===`,
            jpegBuf: aiBuf,
          });
        }
      } else if (f.kind === "image") {
        if (visualItems.length >= MAX_KEY_PAGES) continue;
        const aiBuf = await cpuRamSemaphore.run(() =>
          sharp(absPath)
            .rotate()
            .resize({ width: AI_IMAGE_MAX_WIDTH, withoutEnlargement: true })
            .jpeg({ quality: 86 })
            .toBuffer()
        );
        visualItems.push({
          label: `=== FOTO KUNCI (${f.name}) ===`,
          jpegBuf: aiBuf,
        });
      }
    }

    // Tambahkan halaman kunci jawaban yang terdeteksi di dalam PDF lembar soal
    for (const item of embeddedSoalKeyPages) {
      const absPath = path.join(UPLOAD_DIR, item.file.storedPath);
      for (const localPage of item.pages) {
        if (visualItems.length >= MAX_KEY_PAGES) break;
        const rendered = await cpuRamSemaphore.run(() =>
          renderPdfRangeToJpegs(
            absPath,
            localPage,
            localPage,
            tmpDir,
            `ek${item.file.index}-p${localPage}`
          )
        );
        if (rendered[0]) {
          const aiBuf = await cpuRamSemaphore.run(() =>
            sharp(rendered[0])
              .resize({ width: AI_IMAGE_MAX_WIDTH, withoutEnlargement: true })
              .jpeg({ quality: 86 })
              .toBuffer()
          );
          visualItems.push({
            label: `=== HALAMAN KUNCI DALAM DOKUMEN (Hal. ${localPage} dari ${item.file.name}) ===`,
            jpegBuf: aiBuf,
          });
        }
      }
    }

    let allEntries: StructuredAnswerKeyEntry[] = [];

    if (textParts.length > 0) {
      const textEntries = await callGeminiAnswerKeyBatch(
        ai,
        textParts,
        "tabel"
      );
      allEntries = mergeStructuredKeyEntries(allEntries, textEntries);
    }

    for (let i = 0; i < visualItems.length; i += BATCH_VISUAL_SIZE) {
      const slice = visualItems.slice(i, i + BATCH_VISUAL_SIZE);
      const batchParts: Part[] = [];
      for (const v of slice) {
        batchParts.push({ text: v.label });
        batchParts.push({
          inlineData: {
            mimeType: "image/jpeg",
            data: v.jpegBuf.toString("base64"),
          },
        });
      }
      const batchEntries = await callGeminiAnswerKeyBatch(
        ai,
        batchParts,
        `hal ${i + 1}-${i + slice.length}`
      );
      allEntries = mergeStructuredKeyEntries(allEntries, batchEntries);
    }

    if (allEntries.length === 0) return "";

    const sourceNames = [
      ...kunciFiles.map((f) => f.name),
      ...embeddedSoalKeyPages.map(
        (e) => `${e.file.name} (hal. ${e.pages.join(",")})`
      ),
    ].join(", ");

    return serializeAnswerKeyEnvelope(allEntries, sourceNames);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function callGeminiChunkWithFallback(
  ai: GoogleGenAI,
  parts: Part[],
  label: string
): Promise<{
  data: {
    meta?: Record<string, unknown>;
    questions?: RawChunkQuestion[];
    embeddedAnswerKeys?: unknown;
  };
  modelUsed: string;
}> {
  const models = getModelOrder();
  let lastErr: unknown = null;

  for (const modelName of models) {
    for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
      try {
        const resp = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: [{ role: "user", parts }],
            config: {
              temperature: AI_TEMPERATURE,
              maxOutputTokens: 32768,
              responseMimeType: "application/json",
              responseSchema: CHUNK_RESPONSE_SCHEMA,
            },
          }),
          GEMINI_CALL_TIMEOUT_MS,
          `${label} (${modelName})`
        );

        const rawText = (resp.text ?? "").trim();
        if (!rawText) throw new Error("Respons AI kosong.");

        const cleaned = rawText
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/i, "");
        const parsed = JSON.parse(cleaned) as {
          meta?: Record<string, unknown>;
          questions?: RawChunkQuestion[];
          embeddedAnswerKeys?: unknown;
        };
        return { data: parsed, modelUsed: modelName };
      } catch (err) {
        lastErr = err;
        console.warn(
          `[IMPORT_WORKER] ${label} model ${modelName} percobaan ${attempt} gagal:`,
          err instanceof Error ? err.message : String(err)
        );

        if (isRetryableError(err) && attempt < MAX_CHUNK_RETRIES) {
          const backoffMs =
            attempt * attempt * 3000 + Math.floor(Math.random() * 1200);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        break;
      }
    }

    if (!canFallbackModel(lastErr)) {
      throw lastErr;
    }
  }

  throw lastErr ?? new Error("Semua model AI gagal memproses bagian ini.");
}

async function isJobCancelled(jobId: string): Promise<boolean> {
  const row = await prisma.importJob.findUnique({
    where: { id: jobId },
    select: { status: true },
  });
  return !row || row.status === "CANCELLED";
}

async function processSingleChunk(
  ai: GoogleGenAI,
  job: {
    id: string;
    note: string;
    autoCrop: boolean;
    totalPages: number;
    answerKeyText: string | null;
  },
  manifest: ManifestFile[],
  chunk: {
    id: string;
    chunkIndex: number;
    label: string;
    startPage: number;
    endPage: number;
    overlapPage: number | null;
  }
): Promise<void> {
  if (await isJobCancelled(job.id)) return;

  await prisma.importChunk.update({
    where: { id: chunk.id },
    data: {
      status: "PROCESSING",
      attempts: { increment: 1 },
      errorMessage: null,
      startedAt: new Date(),
    },
  });

  const safeJobId = job.id.replace(/[^a-zA-Z0-9_-]/g, "");
  const tmpDir = await mkdtemp(
    path.join(os.tmpdir(), `cbt-c${chunk.chunkIndex}-`)
  );

  try {
    const pageFileMap = new Map<number, string>();
    const aiParts: Part[] = [];
    const newPreviewEntries: Array<{ page: number; url: string }> = [];

    // Susun prompt khusus chunk ini
    const promptLines = [CHUNK_DOC_PROMPT];
    if (job.totalPages > 0) {
      promptLines.push(
        `\nRentang halaman pada bagian ini: Halaman ${chunk.startPage} sampai ${chunk.endPage} (dari total ${job.totalPages} halaman dokumen).`
      );
    }
    if (chunk.overlapPage !== null) {
      promptLines.push(
        `\nPENTING — HALAMAN SAMBUNGAN (OVERLAP):
Halaman ${chunk.overlapPage} adalah halaman terakhir dari bagian sebelumnya dan disertakan HANYA sebagai konteks jika ada soal/bacaan/gambar yang terpotong melintasi batas Halaman ${chunk.overlapPage} ke Halaman ${chunk.overlapPage + 1}.
- JANGAN ekstrak ulang soal yang teks DAN seluruh opsinya sudah selesai utuh di dalam Halaman ${chunk.overlapPage}.
- EKSTRAK soal dari Halaman ${chunk.overlapPage} HANYA jika teks soal, gambar, atau pilihan jawabannya bersambung ke Halaman ${chunk.overlapPage + 1}.
- Ekstrak SEMUA soal baru yang dimulai di Halaman ${chunk.overlapPage + 1} sampai Halaman ${chunk.endPage}.`
      );
    }
    const keyEnvelope = deserializeAnswerKeyEnvelope(job.answerKeyText);

    if (keyEnvelope.rawText) {
      promptLines.push(
        `\nKUNCI JAWABAN RESMI (WAJIB DIIKUTI 100% SESUAI NOMOR SOAL — DILARANG DIUBAH):\n${keyEnvelope.rawText}`
      );
    }
    if (job.note) {
      promptLines.push(`\nCatatan tambahan dari guru: ${job.note}`);
    }
    aiParts.push({ text: promptLines.join("\n") });

    // TAHAP CPU/RAM (Concurrency = 1): render halaman untuk chunk ini saja
    await cpuRamSemaphore.run(async () => {
      if (chunk.startPage > 0 && chunk.endPage >= chunk.startPage) {
        const soalVisualFiles = manifest.filter(
          (f) => f.role === "soal" && f.kind !== "spreadsheet" && f.pageCount > 0
        );

        // Render per file yang beririsan dengan [chunk.startPage..chunk.endPage]
        for (const f of soalVisualFiles) {
          const ovStart = Math.max(chunk.startPage, f.startGlobalPage);
          const ovEnd = Math.min(chunk.endPage, f.endGlobalPage);
          if (ovStart > ovEnd) continue;

          const absPath = path.join(UPLOAD_DIR, f.storedPath);
          if (f.kind === "pdf") {
            const localStart = ovStart - f.startGlobalPage + 1;
            const localEnd = ovEnd - f.startGlobalPage + 1;
            const renderedPaths = await renderPdfRangeToJpegs(
              absPath,
              localStart,
              localEnd,
              tmpDir,
              `f${f.index}`
            );
            for (let i = 0; i < renderedPaths.length; i++) {
              const gp = ovStart + i;
              if (gp <= ovEnd) {
                pageFileMap.set(gp, renderedPaths[i]);
              }
            }
          } else if (f.kind === "image") {
            const outPath = path.join(tmpDir, `img-p${ovStart}.jpg`);
            await sharp(absPath)
              .rotate()
              .jpeg({ quality: 88 })
              .toFile(outPath);
            pageFileMap.set(ovStart, outPath);
          }
        }

        // Buat preview WebP (jika belum ada) & JPEG mini untuk Gemini — SATU PER SATU (serial!)
        for (let gp = chunk.startPage; gp <= chunk.endPage; gp++) {
          const jpgPath = pageFileMap.get(gp);
          if (!jpgPath) continue;

          const previewFilename = `tmp-job-${safeJobId}-p${gp}.webp`;
          const previewFullPath = path.join(UPLOAD_DIR, previewFilename);
          if (!(await fileExists(previewFullPath))) {
            await sharp(jpgPath)
              .resize({
                width: PREVIEW_IMAGE_MAX_WIDTH,
                withoutEnlargement: true,
              })
              .webp({ quality: 80 })
              .toFile(previewFullPath);
          }
          newPreviewEntries.push({
            page: gp,
            url: `/api/uploads/${previewFilename}`,
          });

          const aiBuf = await sharp(jpgPath)
            .resize({ width: AI_IMAGE_MAX_WIDTH, withoutEnlargement: true })
            .jpeg({ quality: 86 })
            .toBuffer();

          const overlapTag =
            chunk.overlapPage === gp ? " [KONTEKS SAMBUNGAN]" : "";
          aiParts.push({ text: `=== HALAMAN ${gp}${overlapTag} ===` });
          aiParts.push({
            inlineData: {
              mimeType: "image/jpeg",
              data: aiBuf.toString("base64"),
            },
          });
        }
      }

      // Sertakan spreadsheet non-template pada chunk 0
      if (chunk.chunkIndex === 0) {
        const soalSheets = manifest.filter(
          (f) => f.role === "soal" && f.kind === "spreadsheet"
        );
        for (const f of soalSheets) {
          const absPath = path.join(UPLOAD_DIR, f.storedPath);
          const buf = await readFile(absPath);
          const parsed = await parseSpreadsheetFile(buf, f.name);
          const sheetText = parsed.isTemplate
            ? JSON.stringify(parsed.payload.questions)
            : parsed.markdownText;
          if (sheetText) {
            aiParts.push({
              text: `=== DATA TABEL EXCEL/CSV (${f.name}) ===\n${sheetText}`,
            });
          }
        }
      }
    });

    if (await isJobCancelled(job.id)) return;

    // TAHAP NETWORK AI (Concurrency = 2 — di luar cpuRamSemaphore!)
    const { data: aiData, modelUsed } = await callGeminiChunkWithFallback(
      ai,
      aiParts,
      chunk.label
    );

    if (await isJobCancelled(job.id)) return;

    const chunkEmbeddedKeys = normalizeEmbeddedKeys(aiData.embeddedAnswerKeys);
    const combinedChunkLookup = buildOfficialKeyLookup(
      mergeStructuredKeyEntries(keyEnvelope.entries, chunkEmbeddedKeys)
    );

    const normalizedQuestions = (aiData.questions ?? [])
      .map((q) =>
        normalizeChunkQuestion(
          q,
          chunk.startPage,
          chunk.endPage,
          combinedChunkLookup
        )
      )
      .filter((q): q is StoredChunkQuestion => q !== null);

    // TAHAP AUTO-CROP (Concurrency = 1, serial satu gambar per satu gambar!)
    if (job.autoCrop && pageFileMap.size > 0) {
      await cpuRamSemaphore.run(async () => {
        for (const q of normalizedQuestions) {
          if (!q.needsImage || q.imageParts.length === 0) continue;
          const urls: string[] = [];
          for (const part of q.imageParts) {
            const pagePath = pageFileMap.get(part.page);
            if (!pagePath || !isValidBox(part.box)) continue;
            try {
              const cropped = await autoCropFromFile(pagePath, part.box);
              if (cropped) {
                part.url = cropped.url;
                part.box = cropped.box;
                urls.push(cropped.url);
              }
            } catch (cropErr) {
              console.error("[IMPORT_WORKER] AUTO_CROP_ERROR:", cropErr);
            }
          }
          q.imageUrls = urls;
          q.imageUrl = urls[0] ?? null;
        }
      });
    }

    const storedResult: StoredChunkResult = {
      meta: aiData.meta,
      questions: normalizedQuestions,
      ...(chunkEmbeddedKeys.length > 0
        ? { embeddedAnswerKeys: chunkEmbeddedKeys }
        : {}),
    };

    // Simpan hasil chunk + update preview global & counter job secara atomik
    await prisma.$transaction(async (tx) => {
      await tx.importChunk.update({
        where: { id: chunk.id },
        data: {
          status: "COMPLETED",
          modelUsed,
          questionCount: normalizedQuestions.length,
          resultJson: JSON.stringify(storedResult),
          errorMessage: null,
          finishedAt: new Date(),
        },
      });

      const currentJob = await tx.importJob.findUnique({
        where: { id: job.id },
        select: { pageImagesJson: true, totalPages: true, totalChunks: true },
      });

      if (currentJob) {
        let pageImages: string[] = [];
        try {
          const parsed = JSON.parse(currentJob.pageImagesJson);
          if (Array.isArray(parsed)) pageImages = parsed.map(String);
        } catch {
          pageImages = [];
        }
        while (pageImages.length < currentJob.totalPages) {
          pageImages.push("");
        }
        for (const entry of newPreviewEntries) {
          if (entry.page >= 1 && entry.page <= pageImages.length) {
            pageImages[entry.page - 1] = entry.url;
          }
        }

        const chunkStats = await tx.importChunk.findMany({
          where: { jobId: job.id },
          select: { status: true, questionCount: true },
        });
        const completedChunks = chunkStats.filter(
          (c) => c.status === "COMPLETED"
        ).length;
        const failedChunks = chunkStats.filter(
          (c) => c.status === "FAILED"
        ).length;
        const extractedCount = chunkStats.reduce(
          (sum, c) => sum + c.questionCount,
          0
        );

        await tx.importJob.update({
          where: { id: job.id },
          data: {
            pageImagesJson: JSON.stringify(pageImages),
            completedChunks,
            failedChunks,
            extractedCount,
            progressMessage: `${completedChunks}/${currentJob.totalChunks} bagian selesai • ${extractedCount} soal terbaca (${modelUsed})`,
          },
        });
      }
    });
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Gagal mengekstrak soal pada bagian ini.";

    let friendlyMsg = msg;
    if (msg.includes("ENOENT") && msg.includes("pdftoppm")) {
      friendlyMsg =
        "Utilitas pdftoppm belum terpasang di server (apt install poppler-utils).";
    } else if (
      msg.includes("429") ||
      msg.includes("RESOURCE_EXHAUSTED") ||
      msg.toLowerCase().includes("quota")
    ) {
      friendlyMsg =
        "Kuota Gemini API sedang padat (429). Klik 'Ulangi Bagian Gagal' setelah 1 menit.";
    } else if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
      friendlyMsg =
        "Server Gemini AI sedang padat (503). Klik 'Ulangi Bagian Gagal' sebentar lagi.";
    }

    await prisma.$transaction(async (tx) => {
      await tx.importChunk.update({
        where: { id: chunk.id },
        data: {
          status: "FAILED",
          errorMessage: friendlyMsg,
          finishedAt: new Date(),
        },
      });

      const chunkStats = await tx.importChunk.findMany({
        where: { jobId: job.id },
        select: { status: true, questionCount: true },
      });
      const completedChunks = chunkStats.filter(
        (c) => c.status === "COMPLETED"
      ).length;
      const failedChunks = chunkStats.filter(
        (c) => c.status === "FAILED"
      ).length;
      const extractedCount = chunkStats.reduce(
        (sum, c) => sum + c.questionCount,
        0
      );

      await tx.importJob.update({
        where: { id: job.id },
        data: {
          completedChunks,
          failedChunks,
          extractedCount,
        },
      });
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

function normalizeForDedup(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 140);
}

function textSimilarityPrefix(a: string, b: string): number {
  const na = normalizeForDedup(a);
  const nb = normalizeForDedup(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const minLen = Math.min(na.length, nb.length);
  if (minLen < 16) return 0;
  if (na.startsWith(nb.slice(0, minLen)) || nb.startsWith(na.slice(0, minLen))) {
    return 0.9;
  }
  let same = 0;
  for (let i = 0; i < minLen; i++) {
    if (na[i] === nb[i]) same++;
  }
  return same / minLen;
}

function questionCompletenessScore(q: StoredChunkQuestion): number {
  return (
    q.text.length +
    q.options.join("").length +
    q.explanation.length * 0.25 +
    q.imageUrls.length * 200
  );
}

async function generateUniqueExamCode(): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = crypto.randomBytes(3).toString("hex").toUpperCase();
    const exists = await prisma.exam.findUnique({
      where: { code },
      select: { id: true },
    });
    if (!exists) return code;
  }
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

export async function finalizeImportJob(
  jobId: string,
  options?: { allowPartial?: boolean }
): Promise<MergedJobResult> {
  await ensureSqliteWal();

  const job = await prisma.importJob.findUnique({
    where: { id: jobId },
    include: { chunks: { orderBy: { chunkIndex: "asc" } } },
  });

  if (!job) {
    throw new Error("Job impor tidak ditemukan.");
  }

  const completedChunks = job.chunks.filter(
    (c) => c.status === "COMPLETED" && c.resultJson
  );

  if (completedChunks.length === 0) {
    throw new Error("Belum ada bagian yang berhasil diekstrak.");
  }

  let firstMeta: Record<string, unknown> = {};
  const mergedQuestions: StoredChunkQuestion[] = [];
  let allOfficialKeys: StructuredAnswerKeyEntry[] =
    deserializeAnswerKeyEnvelope(job.answerKeyText).entries;

  for (const chunk of completedChunks) {
    let parsed: StoredChunkResult;
    try {
      parsed = JSON.parse(chunk.resultJson!) as StoredChunkResult;
    } catch {
      continue;
    }

    if (
      Array.isArray(parsed.embeddedAnswerKeys) &&
      parsed.embeddedAnswerKeys.length > 0
    ) {
      allOfficialKeys = mergeStructuredKeyEntries(
        allOfficialKeys,
        parsed.embeddedAnswerKeys
      );
    }

    if (
      Object.keys(firstMeta).length === 0 &&
      parsed.meta &&
      typeof parsed.meta === "object"
    ) {
      firstMeta = parsed.meta;
    }

    const incomingList = Array.isArray(parsed.questions)
      ? parsed.questions
      : [];

    // Deduplikasi soal di perbatasan overlap dengan 8 soal terakhir dari chunk sebelumnya
    const prevBoundaryStart = Math.max(0, mergedQuestions.length - 8);

    for (const q of incomingList) {
      let duplicateIdx = -1;
      if (chunk.chunkIndex > 0) {
        for (let i = prevBoundaryStart; i < mergedQuestions.length; i++) {
          const prev = mergedQuestions[i];
          const sameSourceNum =
            Boolean(q.sourceNumber) &&
            Boolean(prev.sourceNumber) &&
            q.sourceNumber === prev.sourceNumber;
          const sim = textSimilarityPrefix(q.text, prev.text);

          if (sim >= 0.8 || (sameSourceNum && sim >= 0.45)) {
            duplicateIdx = i;
            break;
          }
        }
      }

      if (duplicateIdx >= 0) {
        // Pertahankan versi soal yang lebih lengkap
        if (
          questionCompletenessScore(q) >
          questionCompletenessScore(mergedQuestions[duplicateIdx])
        ) {
          mergedQuestions[duplicateIdx] = q;
        }
      } else {
        mergedQuestions.push(q);
      }
    }
  }

  if (mergedQuestions.length === 0) {
    throw new Error("Tidak ada soal valid yang berhasil digabungkan.");
  }

  // Terapkan kunci jawaban resmi secara deterministik ke seluruh soal hasil penggabungan
  if (allOfficialKeys.length > 0) {
    const finalKeyLookup = buildOfficialKeyLookup(allOfficialKeys);
    const hasAnySourceNumber = mergedQuestions.some((q) =>
      Boolean(normalizeSourceNumber(q.sourceNumber))
    );

    for (let idx = 0; idx < mergedQuestions.length; idx++) {
      const q = mergedQuestions[idx];
      const normNum = normalizeSourceNumber(q.sourceNumber);
      const matchedKey =
        (normNum ? finalKeyLookup.get(normNum) : undefined) ??
        (!hasAnySourceNumber ? finalKeyLookup.get(String(idx + 1)) : undefined);

      if (!matchedKey) continue;

      const reconciled = reconcileQuestionAnswer({
        questionType: q.questionType,
        options: q.options,
        answerIndex: q.answerIndex,
        answerIndices: q.answerIndices,
        trueFalseAnswers: q.trueFalseAnswers,
        explanation: q.explanation,
        officialKey: matchedKey,
      });

      if (reconciled.enforcedFromOfficialKey) {
        q.questionType = reconciled.questionType;
        q.answerIndex = reconciled.answerIndex;
        q.answerIndices = reconciled.answerIndices;
        q.trueFalseAnswers = reconciled.trueFalseAnswers;

        if (reconciled.changedByOfficialKey) {
          const formattedKey = formatDisplayAnswerKey(q);
          const noteSuffix = matchedKey.note ? ` — ${matchedKey.note}` : "";
          const notice = `**Kunci Jawaban Resmi Dokumen:** ${formattedKey}${noteSuffix}`;
          q.explanation = q.explanation
            ? `${notice}\n\n${q.explanation}`
            : notice;
        }
      }
    }
  }

  const finalMeta = {
    title:
      typeof firstMeta.title === "string" && firstMeta.title.trim()
        ? firstMeta.title.trim()
        : "Paket Ujian CBT",
    subject:
      typeof firstMeta.subject === "string" && firstMeta.subject.trim()
        ? firstMeta.subject.trim()
        : "Umum",
    level:
      typeof firstMeta.level === "string" && firstMeta.level.trim()
        ? firstMeta.level.trim()
        : "Umum",
    durationMinutes:
      typeof firstMeta.durationMinutes === "number" &&
      firstMeta.durationMinutes > 0
        ? Math.max(1, Math.min(300, Math.round(firstMeta.durationMinutes)))
        : 60,
    passingGrade:
      typeof firstMeta.passingGrade === "number" &&
      firstMeta.passingGrade >= 0 &&
      firstMeta.passingGrade <= 100
        ? Math.round(firstMeta.passingGrade)
        : 75,
    allowShuffle:
      typeof firstMeta.allowShuffle === "boolean"
        ? firstMeta.allowShuffle
        : true,
    showDiscussion:
      typeof firstMeta.showDiscussion === "boolean"
        ? firstMeta.showDiscussion
        : true,
    mode: "PRACTICE" as const,
  };

  const validQuestions: StoredChunkQuestion[] = [];
  for (const q of mergedQuestions) {
    const check = examImportSchema.shape.questions.element.safeParse({
      questionType: q.questionType,
      topic: q.topic,
      text: q.text,
      options: q.options,
      answerIndex: q.answerIndex,
      answerIndices: q.answerIndices,
      trueFalseAnswers: q.trueFalseAnswers,
      explanation: q.explanation,
      needsImage: q.needsImage,
      imageHint: q.imageHint,
      imageUrl: q.imageUrl,
      imageUrls: q.imageUrls,
    });
    if (check.success) {
      validQuestions.push(q);
    }
  }

  if (validQuestions.length === 0) {
    throw new Error("Hasil ekstraksi tidak memenuhi struktur soal yang valid.");
  }

  const payloadQuestions: QuestionInput[] = validQuestions.map((q) => ({
    questionType: q.questionType,
    topic: q.topic,
    text: q.text,
    options: q.options,
    answerIndex: q.answerIndex,
    answerIndices: q.answerIndices,
    trueFalseAnswers: q.trueFalseAnswers,
    explanation: q.explanation,
    needsImage: q.needsImage,
    imageHint: q.imageHint,
    imageUrl: q.imageUrl,
    imageUrls: q.imageUrls,
  }));

  const validated = examImportSchema.parse({
    meta: finalMeta,
    questions: payloadQuestions,
  });

  let pageImages: string[] = [];
  try {
    const parsed = JSON.parse(job.pageImagesJson);
    if (Array.isArray(parsed)) pageImages = parsed.map(String);
  } catch {
    pageImages = [];
  }

  let draftExamId: string | null = job.examId ?? null;
  let draftCode: string | null = null;
  let finalData: ExamImportPayload = validated;

  if (job.mode === "CREATE_DRAFT") {
    if (draftExamId) {
      const existingExam = await prisma.exam.findFirst({
        where: { id: draftExamId, authorId: job.authorId },
        select: { id: true, code: true },
      });
      if (existingExam) {
        const updated = await prisma.$transaction(async (tx) => {
          await tx.question.deleteMany({ where: { examId: existingExam.id } });
          return tx.exam.update({
            where: { id: existingExam.id },
            data: {
              title: validated.meta.title,
              subject: validated.meta.subject,
              level: validated.meta.level,
              durationMinutes: validated.meta.durationMinutes,
              passingGrade: validated.meta.passingGrade,
              allowShuffle: validated.meta.allowShuffle,
              showDiscussion: validated.meta.showDiscussion,
              questions: {
                create: validated.questions.map((q, idx) =>
                  serializeQuestionForDb(q, idx + 1)
                ),
              },
            },
            select: {
              id: true,
              code: true,
              questions: { orderBy: { order: "asc" }, select: { id: true } },
            },
          });
        });
        draftExamId = updated.id;
        draftCode = updated.code;
        finalData = {
          ...validated,
          questions: validated.questions.map((q, idx) => ({
            ...q,
            id: updated.questions[idx]?.id,
          })),
        };
      } else {
        draftExamId = null;
      }
    }

    if (!draftExamId) {
      const code = await generateUniqueExamCode();
      const created = await prisma.exam.create({
        data: {
          code,
          title: validated.meta.title,
          subject: validated.meta.subject,
          level: validated.meta.level,
          durationMinutes: validated.meta.durationMinutes,
          passingGrade: validated.meta.passingGrade,
          allowShuffle: validated.meta.allowShuffle,
          showDiscussion: validated.meta.showDiscussion,
          mode: validated.meta.mode,
          status: "DRAFT",
          isActive: false,
          authorId: job.authorId,
          questions: {
            create: validated.questions.map((q, idx) =>
              serializeQuestionForDb(q, idx + 1)
            ),
          },
        },
        select: {
          id: true,
          code: true,
          questions: { orderBy: { order: "asc" }, select: { id: true } },
        },
      });
      draftExamId = created.id;
      draftCode = created.code;
      finalData = {
        ...validated,
        questions: validated.questions.map((q, idx) => ({
          ...q,
          id: created.questions[idx]?.id,
        })),
      };
    }
  }

  const imageMeta = validQuestions.map((q) => {
    const parts = (q.imageParts ?? []).map((p) => ({
      page: p.page,
      box: p.box,
    }));
    return {
      page: parts[0]?.page ?? 0,
      box: parts[0]?.box ?? [],
      parts,
    };
  });

  const mergedResult: MergedJobResult = {
    data: finalData,
    pageImages,
    imageMeta,
    draftExamId,
    draftCode,
    usedAi: true,
  };

  const allCompleted = job.chunks.every((c) => c.status === "COMPLETED");

  await prisma.importJob.update({
    where: { id: job.id },
    data: {
      examId: draftExamId,
      mergedResultJson: JSON.stringify(mergedResult),
      extractedCount: finalData.questions.length,
      ...(allCompleted
        ? {
            status: "COMPLETED",
            progressMessage: `Selesai! ${finalData.questions.length} soal siap diperiksa di Editor.`,
            errorMessage: null,
            finishedAt: new Date(),
          }
        : options?.allowPartial
          ? {
              progressMessage: `Hasil sebagian (${finalData.questions.length} soal) siap dibuka di Editor.`,
            }
          : {}),
    },
  });

  // Hapus folder mentah PDF/foto jika semua chunk sudah berhasil
  if (allCompleted) {
    await removeJobDir(job.id);
  }

  return mergedResult;
}

async function processSingleJob(jobId: string): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "FAILED",
        errorMessage: "GEMINI_API_KEY belum diatur di file .env server.",
        progressMessage: "Gagal: GEMINI_API_KEY belum diatur.",
        finishedAt: new Date(),
      },
    });
    return;
  }

  const job = await prisma.importJob.findUnique({
    where: { id: jobId },
    include: { chunks: { orderBy: { chunkIndex: "asc" } } },
  });
  if (!job || job.status === "CANCELLED" || job.status === "COMPLETED") return;

  let manifest: ManifestFile[] = [];
  try {
    manifest = JSON.parse(job.filesManifestJson) as ManifestFile[];
  } catch {
    manifest = [];
  }

  const ai = new GoogleGenAI({ apiKey });

  // 1. Ekstrak kunci jawaban 1x saja di awal (dari file kunci terpisah DAN/ATAU halaman kunci di dalam PDF soal)
  const kunciFiles = manifest.filter((f) => f.role === "kunci");
  const soalPdfFiles = manifest.filter(
    (f) => f.role === "soal" && f.kind === "pdf"
  );
  let answerKeyText = job.answerKeyText;
  if (!answerKeyText) {
    const embeddedSoalKeyPages =
      await detectEmbeddedKeyPagesInSoalPdfs(soalPdfFiles);

    if (kunciFiles.length > 0 || embeddedSoalKeyPages.length > 0) {
      if (await isJobCancelled(job.id)) {
        await removeJobDir(job.id);
        return;
      }
      await prisma.importJob.update({
        where: { id: job.id },
        data: {
          status: "EXTRACTING_KEY",
          progressMessage:
            kunciFiles.length > 0
              ? "Membaca lampiran kunci jawaban secara terstruktur (1x untuk semua bagian)..."
              : "Mendeteksi & membaca halaman kunci jawaban di dalam dokumen PDF...",
        },
      });

      try {
        answerKeyText = await extractAnswerKeyOnce(
          ai,
          kunciFiles,
          embeddedSoalKeyPages
        );
        await prisma.importJob.update({
          where: { id: job.id },
          data: { answerKeyText },
        });
      } catch (keyErr) {
        console.warn("[IMPORT_WORKER] Gagal membaca kunci jawaban:", keyErr);
        answerKeyText = "";
      }
    }
  }

  if (await isJobCancelled(job.id)) {
    await removeJobDir(job.id);
    return;
  }

  await prisma.importJob.update({
    where: { id: job.id },
    data: {
      status: "PROCESSING",
      errorMessage: null,
      progressMessage: `Memproses ${job.totalChunks} bagian (${job.totalPages > 0 ? `${job.totalPages} halaman` : "tabel"}) dengan 2 jalur paralel hemat RAM...`,
    },
  });

  // 2. Proses seluruh chunk PENDING dengan pool concurrency = AI_CONCURRENCY (2)
  const pendingChunks = job.chunks.filter((c) => c.status === "PENDING");
  let cursor = 0;

  const jobContext = {
    id: job.id,
    note: job.note,
    autoCrop: job.autoCrop,
    totalPages: job.totalPages,
    answerKeyText: answerKeyText || null,
  };

  const workerFn = async () => {
    while (cursor < pendingChunks.length) {
      if (await isJobCancelled(job.id)) return;
      const myIdx = cursor++;
      const chunk = pendingChunks[myIdx];
      if (!chunk) break;
      await processSingleChunk(ai, jobContext, manifest, chunk);
    }
  };

  const workerCount = Math.min(AI_CONCURRENCY, Math.max(1, pendingChunks.length));
  await Promise.all(Array.from({ length: workerCount }, () => workerFn()));

  // 3. Evaluasi status akhir job
  const latest = await prisma.importJob.findUnique({
    where: { id: job.id },
    include: { chunks: { orderBy: { chunkIndex: "asc" } } },
  });
  if (!latest) return;

  if (latest.status === "CANCELLED") {
    await removeJobDir(job.id);
    return;
  }

  const completedCount = latest.chunks.filter(
    (c) => c.status === "COMPLETED"
  ).length;
  const failedCount = latest.chunks.filter((c) => c.status === "FAILED").length;
  const pendingCount = latest.chunks.filter(
    (c) => c.status === "PENDING" || c.status === "PROCESSING"
  ).length;

  if (pendingCount > 0) {
    // Masih ada chunk belum diproses (kemungkinan baru di-retry)
    return;
  }

  if (failedCount === 0 && completedCount === latest.chunks.length) {
    try {
      await finalizeImportJob(job.id);
    } catch (finErr) {
      await prisma.importJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorMessage:
            finErr instanceof Error
              ? finErr.message
              : "Gagal menggabungkan hasil ekstraksi.",
          progressMessage: "Gagal menggabungkan hasil soal.",
          finishedAt: new Date(),
        },
      });
    }
  } else if (completedCount > 0) {
    await prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: "PARTIAL_FAILED",
        completedChunks: completedCount,
        failedChunks: failedCount,
        progressMessage: `${completedCount}/${latest.chunks.length} bagian berhasil, ${failedCount} bagian gagal. Klik "Ulangi Bagian Gagal" tanpa mengulang dari awal.`,
        errorMessage: `${failedCount} bagian gagal diproses.`,
        finishedAt: new Date(),
      },
    });
  } else {
    const firstChunkErr =
      latest.chunks.find((c) => c.errorMessage)?.errorMessage ||
      "Semua bagian gagal diproses.";
    await prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        completedChunks: 0,
        failedChunks: failedCount,
        progressMessage: "Proses gagal. Anda dapat mencoba ulang.",
        errorMessage: firstChunkErr,
        finishedAt: new Date(),
      },
    });
  }
}

const globalWorkerState = globalThis as unknown as {
  cbtImportWorkerRunning?: boolean;
  cbtImportRecoveryDone?: boolean;
};

async function recoverStaleJobsIfNeeded(): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_CHUNK_MS);
  const firstBoot = !globalWorkerState.cbtImportRecoveryDone;
  globalWorkerState.cbtImportRecoveryDone = true;

  // Reset chunk PROCESSING yang macet (saat restart container / OOM)
  await prisma.importChunk.updateMany({
    where: firstBoot
      ? { status: "PROCESSING" }
      : { status: "PROCESSING", startedAt: { lt: cutoff } },
    data: { status: "PENDING" },
  });

  if (firstBoot) {
    await prisma.importJob.updateMany({
      where: { status: { in: ["EXTRACTING_KEY", "PROCESSING"] } },
      data: {
        status: "PENDING",
        progressMessage: "Melanjutkan otomatis setelah server restart...",
      },
    });
  }
}

export function kickImportWorker(): void {
  if (globalWorkerState.cbtImportWorkerRunning) return;
  globalWorkerState.cbtImportWorkerRunning = true;

  void (async () => {
    try {
      await ensureSqliteWal();
      void cleanupOldTempUploads();
      await recoverStaleJobsIfNeeded();

      while (true) {
        const nextJob = await prisma.importJob.findFirst({
          where: { status: { in: ["PENDING", "EXTRACTING_KEY", "PROCESSING"] } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });

        if (!nextJob) break;

        try {
          await processSingleJob(nextJob.id);
        } catch (err) {
          console.error(
            `[IMPORT_WORKER] Unhandled error pada job ${nextJob.id}:`,
            err
          );
          await prisma.importJob
            .update({
              where: { id: nextJob.id },
              data: {
                status: "FAILED",
                errorMessage:
                  err instanceof Error
                    ? err.message
                    : "Terjadi kesalahan internal pada worker.",
                finishedAt: new Date(),
              },
            })
            .catch(() => {});
        }
      }
    } finally {
      globalWorkerState.cbtImportWorkerRunning = false;
    }
  })();
}

export async function inspectPdfPageCount(buffer: Buffer): Promise<number> {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  return doc.getPageCount();
}
