import { NextResponse } from "next/server";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  kickImportWorker,
  type MergedJobResult,
} from "@/lib/import-worker";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureSqliteWal();
  const { id } = await context.params;

  const job = await prisma.importJob.findFirst({
    where: { id, authorId: session.userId },
    include: {
      chunks: {
        orderBy: { chunkIndex: "asc" },
        select: {
          id: true,
          chunkIndex: true,
          label: true,
          startPage: true,
          endPage: true,
          status: true,
          attempts: true,
          modelUsed: true,
          questionCount: true,
          errorMessage: true,
        },
      },
    },
  });

  if (!job) {
    return NextResponse.json(
      { error: "Job impor tidak ditemukan." },
      { status: 404 }
    );
  }

  // Pastikan worker tetap hidup jika job masih aktif (auto-recovery setelah restart)
  if (["PENDING", "EXTRACTING_KEY", "PROCESSING"].includes(job.status)) {
    kickImportWorker();
  }

  let percent = 0;
  if (job.status === "COMPLETED") {
    percent = 100;
  } else if (job.status === "EXTRACTING_KEY") {
    percent = 8;
  } else if (job.totalChunks > 0) {
    const done = job.completedChunks + job.failedChunks;
    const processing = job.chunks.filter((c) => c.status === "PROCESSING").length;
    const raw = Math.round(((done + processing * 0.35) / job.totalChunks) * 92) + 5;
    percent = Math.max(5, Math.min(97, raw));
  }

  let result: MergedJobResult | null = null;
  if (job.mergedResultJson) {
    try {
      result = JSON.parse(job.mergedResultJson) as MergedJobResult;
    } catch {
      result = null;
    }
  }

  return NextResponse.json({
    id: job.id,
    examId: job.examId,
    mode: job.mode,
    status: job.status,
    percent,
    totalPages: job.totalPages,
    totalChunks: job.totalChunks,
    completedChunks: job.completedChunks,
    failedChunks: job.failedChunks,
    extractedCount: job.extractedCount,
    progressMessage: job.progressMessage,
    errorMessage: job.errorMessage,
    chunks: job.chunks,
    result,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  });
}
