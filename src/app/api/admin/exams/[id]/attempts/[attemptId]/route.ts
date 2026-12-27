import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  gradeExamAttempt,
  hydrateQuestionWithId,
  type AnswerMap,
} from "@/lib/grading";

type RouteContext = { params: Promise<{ id: string; attemptId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id, attemptId } = await context.params;
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: {
      questions: { orderBy: { order: "asc" } },
    },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const attempt = await prisma.attempt.findFirst({
    where: { id: attemptId, examId: exam.id },
  });

  if (!attempt) {
    return NextResponse.json(
      { error: "Data sesi peserta tidak ditemukan." },
      { status: 404 }
    );
  }

  let ansMap: AnswerMap = {};
  try {
    const parsed = JSON.parse(attempt.answersJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      ansMap = parsed as AnswerMap;
    }
  } catch {
    ansMap = {};
  }

  const questions = exam.questions.map(hydrateQuestionWithId);
  const graded = gradeExamAttempt(questions, ansMap);

  return NextResponse.json({
    attemptId: attempt.id,
    studentName: attempt.studentName,
    participantNo: attempt.participantNo,
    score: attempt.score ?? graded.score,
    correctCount: attempt.correctCount ?? graded.correctCount,
    totalQuestions: graded.totalQuestions,
    passingGrade: exam.passingGrade,
    passed: (attempt.score ?? graded.score) >= exam.passingGrade,
    tabSwitchCount: attempt.tabSwitchCount,
    startedAt: attempt.startedAt.toISOString(),
    submittedAt: attempt.submittedAt?.toISOString() ?? null,
    results: graded.results,
  });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id, attemptId } = await context.params;
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    select: { id: true },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const deleted = await prisma.attempt.deleteMany({
    where: { id: attemptId, examId: exam.id },
  });

  if (deleted.count === 0) {
    return NextResponse.json(
      { error: "Data sesi peserta tidak ditemukan." },
      { status: 404 }
    );
  }

  return NextResponse.json({ deleted: true });
}
