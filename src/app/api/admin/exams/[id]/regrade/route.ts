import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  gradeExamAttempt,
  hydrateQuestionWithId,
  type AnswerMap,
} from "@/lib/grading";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: {
      questions: { orderBy: { order: "asc" } },
      attempts: { where: { submittedAt: { not: null } } },
    },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const questions = exam.questions.map(hydrateQuestionWithId);

  let updatedCount = 0;
  await prisma.$transaction(async (tx) => {
    for (const attempt of exam.attempts) {
      let ansMap: AnswerMap = {};
      try {
        const parsed = JSON.parse(attempt.answersJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          ansMap = parsed as AnswerMap;
        }
      } catch {
        ansMap = {};
      }

      const graded = gradeExamAttempt(questions, ansMap);
      if (
        attempt.score !== graded.score ||
        attempt.correctCount !== graded.correctCount
      ) {
        updatedCount++;
      }

      await tx.attempt.update({
        where: { id: attempt.id },
        data: {
          score: graded.score,
          correctCount: graded.correctCount,
        },
      });
    }
  });

  return NextResponse.json({
    ok: true,
    totalAttempts: exam.attempts.length,
    updatedCount,
  });
}
