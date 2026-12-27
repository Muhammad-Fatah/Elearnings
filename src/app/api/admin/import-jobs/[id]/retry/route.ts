import { NextResponse } from "next/server";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { kickImportWorker } from "@/lib/import-worker";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureSqliteWal();
  const { id } = await context.params;

  const job = await prisma.importJob.findFirst({
    where: { id, authorId: session.userId },
    include: { chunks: true },
  });

  if (!job) {
    return NextResponse.json(
      { error: "Job impor tidak ditemukan." },
      { status: 404 }
    );
  }

  if (job.status === "COMPLETED") {
    return NextResponse.json(
      { error: "Job ini sudah selesai sepenuhnya." },
      { status: 400 }
    );
  }

  if (job.status === "CANCELLED") {
    return NextResponse.json(
      { error: "Job yang sudah dibatalkan tidak bisa diulang (file sementara sudah dihapus)." },
      { status: 400 }
    );
  }

  const failedIds = job.chunks
    .filter((c) => c.status === "FAILED")
    .map((c) => c.id);

  if (failedIds.length === 0) {
    // Jika tidak ada chunk FAILED tapi status FAILED (misal gagal saat finalize), set PENDING
    await prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: "PENDING",
        errorMessage: null,
        progressMessage: "Mengulang pemrosesan di server...",
        finishedAt: null,
      },
    });
    kickImportWorker();
    return NextResponse.json({ ok: true, retriedChunks: 0 });
  }

  await prisma.$transaction([
    prisma.importChunk.updateMany({
      where: { id: { in: failedIds } },
      data: {
        status: "PENDING",
        errorMessage: null,
        finishedAt: null,
      },
    }),
    prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: "PENDING",
        failedChunks: 0,
        errorMessage: null,
        finishedAt: null,
        progressMessage: `Mengulang ${failedIds.length} bagian yang gagal...`,
      },
    }),
  ]);

  kickImportWorker();

  return NextResponse.json({ ok: true, retriedChunks: failedIds.length });
}
