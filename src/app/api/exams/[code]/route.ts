import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ code: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { code } = await context.params;
  const normalizedCode = code.trim().toUpperCase();

  const exam = await prisma.exam.findUnique({
    where: { code: normalizedCode },
    select: {
      id: true,
      code: true,
      title: true,
      subject: true,
      level: true,
      durationMinutes: true,
      passingGrade: true,
      allowShuffle: true,
      showDiscussion: true,
      mode: true,
      status: true,
      _count: { select: { questions: true } },
    },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Kode ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  if (exam.status !== "PUBLISHED") {
    return NextResponse.json(
      {
        error:
          exam.status === "DRAFT"
            ? "Paket ujian ini masih berupa draft dan belum dibuka."
            : "Paket ujian ini telah ditutup oleh pengajar.",
        status: exam.status,
      },
      { status: 403 }
    );
  }

  return NextResponse.json({
    id: exam.id,
    code: exam.code,
    title: exam.title,
    subject: exam.subject,
    level: exam.level,
    durationMinutes: exam.durationMinutes,
    passingGrade: exam.passingGrade,
    allowShuffle: exam.allowShuffle,
    showDiscussion: exam.showDiscussion,
    mode: exam.mode,
    questionCount: exam._count.questions,
  });
}
