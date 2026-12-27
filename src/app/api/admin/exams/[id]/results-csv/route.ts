import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };

function csvCell(val: unknown): string {
  let s = String(val ?? "");
  if (typeof val !== "number" && /^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (/[",\r\n;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function GET(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: {
      _count: { select: { questions: true } },
      attempts: {
        where: { submittedAt: { not: null } },
        orderBy: { submittedAt: "desc" },
      },
    },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const header = [
    "No",
    "Nama Peserta",
    "Nomor Peserta / Kelas",
    "Skor",
    "Benar",
    "Total Soal",
    "Status KKM",
    "Pindah Tab",
    "Durasi (Menit)",
    "Waktu Selesai",
  ];

  const rows = exam.attempts.map((a, idx) => {
    const score = a.score ?? 0;
    const durationMin = a.submittedAt
      ? Math.max(
          1,
          Math.round((a.submittedAt.getTime() - a.startedAt.getTime()) / 60000)
        )
      : 0;
    return [
      idx + 1,
      a.studentName,
      a.participantNo,
      score,
      a.correctCount ?? 0,
      exam._count.questions,
      score >= exam.passingGrade ? "Lulus" : "Belum Lulus",
      a.tabSwitchCount,
      durationMin,
      a.submittedAt
        ? a.submittedAt.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })
        : "",
    ]
      .map(csvCell)
      .join(",");
  });

  const csvBody = "\uFEFF" + [header.join(","), ...rows].join("\n");
  const safeCode = exam.code.toLowerCase().replace(/[^a-z0-9_-]/g, "");

  return new NextResponse(csvBody, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="rekap-nilai-${safeCode}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
