import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const source = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: { questions: { orderBy: { order: "asc" } } },
  });

  if (!source) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const newCode = crypto.randomBytes(3).toString("hex").toUpperCase();

  const cloned = await prisma.exam.create({
    data: {
      code: newCode,
      title: `Salinan - ${source.title}`,
      subject: source.subject,
      level: source.level,
      durationMinutes: source.durationMinutes,
      passingGrade: source.passingGrade,
      allowShuffle: source.allowShuffle,
      showDiscussion: source.showDiscussion,
      mode: source.mode,
      status: "DRAFT",
      isActive: false,
      authorId: session.userId,
      questions: {
        create: source.questions.map((q) => ({
          order: q.order,
          questionType: q.questionType,
          topic: q.topic,
          text: q.text,
          imageUrl: q.imageUrl,
          imagesJson: q.imagesJson,
          needsImage: q.needsImage,
          imageHint: q.imageHint,
          optionsJson: q.optionsJson,
          answerIndex: q.answerIndex,
          answerKeyJson: q.answerKeyJson,
          explanation: q.explanation,
        })),
      },
    },
    select: { id: true, code: true, title: true, status: true },
  });

  return NextResponse.json(cloned, { status: 201 });
}
