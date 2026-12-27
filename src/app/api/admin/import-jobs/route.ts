import { NextResponse } from "next/server";
import { writeFile } from "fs/promises";
import path from "path";
import crypto from "crypto";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { examImportSchema, type ExamImportPayload } from "@/lib/exam-schema";
import { parseSpreadsheetFile } from "@/lib/excel-parser";
import { serializeQuestionForDb } from "@/lib/question-utils";
import {
  cleanupOldTempUploads,
  ensureJobDir,
  removeJobDir,
} from "@/lib/upload-storage";
import {
  inspectPdfPageCount,
  kickImportWorker,
  MAX_IMPORT_PAGES,
  planChunksForPages,
  type ManifestFile,
} from "@/lib/import-worker";

export const runtime = "nodejs";

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SPREADSHEET_EXTS = new Set(["xlsx", "csv"]);
const MAX_FILES = 50;
const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024; // 50 MB per file
const MAX_TOTAL_BYTES = 90 * 1024 * 1024; // 90 MB total (aman di bawah limit 100 MB Cloudflare)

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

async function createUniqueDraftExam(
  userId: string,
  payload: ExamImportPayload
): Promise<{ id: string; code: string; questionIds: string[] }> {
  let code = crypto.randomBytes(3).toString("hex").toUpperCase();
  for (let i = 0; i < 6; i++) {
    const exists = await prisma.exam.findUnique({
      where: { code },
      select: { id: true },
    });
    if (!exists) break;
    code = crypto.randomBytes(3).toString("hex").toUpperCase();
  }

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
      questions: { orderBy: { order: "asc" }, select: { id: true } },
    },
  });

  return {
    id: exam.id,
    code: exam.code,
    questionIds: exam.questions.map((q) => q.id),
  };
}

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureSqliteWal();

  const jobs = await prisma.importJob.findMany({
    where: { authorId: session.userId },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      examId: true,
      mode: true,
      status: true,
      totalPages: true,
      totalChunks: true,
      completedChunks: true,
      failedChunks: true,
      extractedCount: true,
      progressMessage: true,
      errorMessage: true,
      createdAt: true,
      finishedAt: true,
    },
  });

  if (
    jobs.some((j) =>
      ["PENDING", "EXTRACTING_KEY", "PROCESSING"].includes(j.status)
    )
  ) {
    kickImportWorker();
  }

  return NextResponse.json({ jobs });
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureSqliteWal();
  void cleanupOldTempUploads();

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Gagal membaca data unggahan. Pastikan ukuran total tidak terlalu besar." },
      { status: 400 }
    );
  }

  const files = formData
    .getAll("files")
    .filter((item): item is File => item instanceof File && item.size > 0);
  const note = String(formData.get("note") ?? "").trim();
  const autoCrop = String(formData.get("autoCrop") ?? "true") !== "false";
  const rawMode = String(formData.get("mode") ?? "CREATE_DRAFT").toUpperCase();
  const mode = rawMode === "APPEND_ONLY" ? "APPEND_ONLY" : "CREATE_DRAFT";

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
      { error: "Pilih minimal 1 file PDF, foto lembar soal, atau Excel." },
      { status: 400 }
    );
  }
  if (files.length > MAX_FILES) {
    return NextResponse.json(
      { error: `Maksimal ${MAX_FILES} file dalam sekali unggah.` },
      { status: 400 }
    );
  }

  let totalBytes = 0;
  const classified: Array<{
    file: File;
    kind: "pdf" | "image" | "spreadsheet";
    role: "soal" | "kunci";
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
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      return NextResponse.json(
        { error: `Ukuran "${file.name}" melebihi batas 50 MB per file.` },
        { status: 400 }
      );
    }
    totalBytes += file.size;
    classified.push({
      file,
      kind,
      role: fileRoles[i] === "kunci" ? "kunci" : "soal",
    });
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    return NextResponse.json(
      {
        error:
          "Total ukuran seluruh file melebihi 90 MB. Kurangi jumlah file atau kompres PDF terlebih dahulu.",
      },
      { status: 400 }
    );
  }

  // JALUR INSTAN 0-TOKEN (Template Excel/CSV resmi)
  if (
    classified.every((f) => f.kind === "spreadsheet" && f.role === "soal")
  ) {
    const parsedSpreadsheets = [];
    for (const item of classified) {
      const buf = Buffer.from(await item.file.arrayBuffer());
      parsedSpreadsheets.push(await parseSpreadsheetFile(buf, item.file.name));
    }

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

        const validated = examImportSchema.safeParse({
          meta: first.payload.meta,
          questions: allQuestions,
        });

        if (validated.success) {
          const draftInfo =
            mode === "CREATE_DRAFT"
              ? await createUniqueDraftExam(session.userId, validated.data)
              : null;

          const finalData: ExamImportPayload = draftInfo
            ? {
                ...validated.data,
                questions: validated.data.questions.map((q, idx) => ({
                  ...q,
                  id: draftInfo.questionIds[idx],
                })),
              }
            : validated.data;

          return NextResponse.json({
            instant: true,
            message: `Selesai instan (0 token AI)! ${finalData.questions.length} soal${
              totalEmbedded > 0 ? ` & ${totalEmbedded} gambar` : ""
            } terbaca dari template Excel.`,
            data: finalData,
            pageImages: [],
            imageMeta: finalData.questions.map(() => ({
              page: 0,
              box: [],
              parts: [],
            })),
            draftExamId: draftInfo?.id ?? null,
            draftCode: draftInfo?.code ?? null,
            usedAi: false,
          });
        }
      }
    }
  }

  // JALUR ASYNC BACKGROUND JOB (Tahan putus & hemat RAM untuk 50–100 halaman)
  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY belum diatur di file .env server." },
      { status: 500 }
    );
  }

  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const jobDir = await ensureJobDir(jobId);

  try {
    const manifest: ManifestFile[] = [];
    let soalGlobalCursor = 0;

    // Tulis file ke disk SATU PER SATU agar RAM tidak melonjak
    for (let i = 0; i < classified.length; i++) {
      const item = classified[i];
      const ext = getFileExt(item.file.name) || "bin";
      const safeExt = ext.replace(/[^a-z0-9]/g, "") || "bin";
      const storedFilename = `${String(i).padStart(2, "0")}-${crypto
        .randomBytes(4)
        .toString("hex")}.${safeExt}`;
      const absPath = path.join(jobDir, storedFilename);
      const buf = Buffer.from(await item.file.arrayBuffer());

      let pageCount = 0;
      if (item.kind === "pdf") {
        try {
          pageCount = await inspectPdfPageCount(buf);
        } catch {
          await removeJobDir(jobId);
          return NextResponse.json(
            {
              error: `File PDF "${item.file.name}" tidak dapat dibaca atau rusak/terproteksi password.`,
            },
            { status: 400 }
          );
        }
        if (pageCount <= 0) {
          await removeJobDir(jobId);
          return NextResponse.json(
            { error: `File PDF "${item.file.name}" tidak memiliki halaman.` },
            { status: 400 }
          );
        }
      } else if (item.kind === "image") {
        pageCount = 1;
      }

      if (item.role === "soal" && pageCount > 0) {
        if (soalGlobalCursor + pageCount > MAX_IMPORT_PAGES) {
          await removeJobDir(jobId);
          return NextResponse.json(
            {
              error: `Total halaman lembar soal (${soalGlobalCursor + pageCount}) melebihi batas maksimal ${MAX_IMPORT_PAGES} halaman per unggahan.`,
            },
            { status: 400 }
          );
        }
      }

      await writeFile(absPath, buf);

      let startGlobalPage = 0;
      let endGlobalPage = 0;
      if (item.role === "soal" && pageCount > 0) {
        startGlobalPage = soalGlobalCursor + 1;
        endGlobalPage = soalGlobalCursor + pageCount;
        soalGlobalCursor = endGlobalPage;
      }

      manifest.push({
        index: i,
        name: item.file.name,
        kind: item.kind,
        role: item.role,
        storedPath: path.posix.join("jobs", jobId, storedFilename),
        pageCount,
        startGlobalPage,
        endGlobalPage,
      });
    }

    const totalPages = soalGlobalCursor;
    const chunkPlans = planChunksForPages(totalPages);

    const job = await prisma.importJob.create({
      data: {
        id: jobId,
        authorId: session.userId,
        mode,
        status: "PENDING",
        note,
        autoCrop,
        totalPages,
        totalChunks: chunkPlans.length,
        completedChunks: 0,
        failedChunks: 0,
        extractedCount: 0,
        progressMessage: `Berhasil diunggah (${
          totalPages > 0 ? `${totalPages} halaman` : "dokumen"
        } → ${chunkPlans.length} bagian). Memulai pemrosesan di server...`,
        filesManifestJson: JSON.stringify(manifest),
        pageImagesJson: JSON.stringify(Array(totalPages).fill("")),
        chunks: {
          create: chunkPlans.map((c) => ({
            chunkIndex: c.chunkIndex,
            label: c.label,
            startPage: c.startPage,
            endPage: c.endPage,
            overlapPage: c.overlapPage,
            status: "PENDING",
          })),
        },
      },
      select: {
        id: true,
        status: true,
        totalPages: true,
        totalChunks: true,
      },
    });

    // Picu background worker tanpa menunggu selesai
    kickImportWorker();

    return NextResponse.json(
      {
        instant: false,
        jobId: job.id,
        status: job.status,
        totalPages: job.totalPages,
        totalChunks: job.totalChunks,
      },
      { status: 202 }
    );
  } catch (err) {
    await removeJobDir(jobId);
    console.error("CREATE_IMPORT_JOB_ERROR:", err);
    return NextResponse.json(
      { error: "Gagal membuat antrean impor soal di server." },
      { status: 500 }
    );
  }
}
