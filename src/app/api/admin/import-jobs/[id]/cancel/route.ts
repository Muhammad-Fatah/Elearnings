import { NextResponse } from "next/server";
import { ensureSqliteWal, prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { removeJobDir } from "@/lib/upload-storage";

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
    select: { id: true, status: true },
  });

  if (!job) {
    return NextResponse.json(
      { error: "Job impor tidak ditemukan." },
      { status: 404 }
    );
  }

  if (job.status === "COMPLETED") {
    return NextResponse.json(
      { error: "Job sudah selesai dan tidak dapat dibatalkan." },
      { status: 400 }
    );
  }

  await prisma.importJob.update({
    where: { id: job.id },
    data: {
      status: "CANCELLED",
      progressMessage: "Dibatalkan oleh admin.",
      finishedAt: new Date(),
    },
  });

  await removeJobDir(job.id);

  return NextResponse.json({ ok: true });
}
