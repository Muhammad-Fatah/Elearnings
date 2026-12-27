import { NextResponse } from "next/server";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { finalizeImportJob } from "@/lib/import-worker";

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
    select: { id: true, status: true, completedChunks: true },
  });

  if (!job) {
    return NextResponse.json(
      { error: "Job impor tidak ditemukan." },
      { status: 404 }
    );
  }

  if (job.completedChunks === 0) {
    return NextResponse.json(
      { error: "Belum ada bagian yang berhasil diekstrak." },
      { status: 400 }
    );
  }

  try {
    const result = await finalizeImportJob(job.id, { allowPartial: true });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menggabungkan hasil soal.",
      },
      { status: 500 }
    );
  }
}
