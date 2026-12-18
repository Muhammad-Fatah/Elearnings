import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  gradeExamAttempt,
  hydrateQuestionWithId,
  type AnswerMap,
} from "@/lib/grading";

type RouteContext = { params: Promise<{ code: string }> };

export async function POST(request: Request, context: RouteContext) {
  const { code } = await context.params;
  const normalizedCode = code.trim().toUpperCase();

  const exam = await prisma.exam.findUnique({
    where: { code: normalizedCode },
    include: {
      questions: { orderBy: { order: "asc" } },
    },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Kode ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const attemptId = String(body?.attemptId ?? "").trim();

  if (!attemptId) {
    return NextResponse.json(
      { error: "ID sesi pengerjaan tidak valid." },
      { status: 400 }
    );
  }

  const attempt = await prisma.attempt.findFirst({
    where: { id: attemptId, examId: exam.id },
  });

  if (!attempt) {
    return NextResponse.json(
      { error: "Sesi ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const questions = exam.questions.map(hydrateQuestionWithId);

  let answersToGrade: AnswerMap = {};
  let finalTabSwitchCount = attempt.tabSwitchCount;
  let finalSubmittedAt = attempt.submittedAt;

  if (attempt.submittedAt) {
    // Idempoten: jika sudah pernah submit, baca jawaban yang tersimpan di DB
    try {
      const parsed = JSON.parse(attempt.answersJson);
      if (parsed && typeof parsed === "object") {
        answersToGrade = parsed as AnswerMap;
      }
    } catch {
      answersToGrade = {};
    }
  } else {
    const rawAnswers = body?.answers;
    if (rawAnswers && typeof rawAnswers === "object" && !Array.isArray(rawAnswers)) {
      answersToGrade = rawAnswers as AnswerMap;
    }

    const rawTabs = Number(body?.tabSwitchCount ?? 0);
    finalTabSwitchCount =
      Number.isFinite(rawTabs) && rawTabs >= 0 ? Math.min(999, Math.round(rawTabs)) : 0;

    const gradedPreview = gradeExamAttempt(questions, answersToGrade);
    finalSubmittedAt = new Date();

    await prisma.attempt.update({
      where: { id: attempt.id },
      data: {
        answersJson: JSON.stringify(answersToGrade),
        score: gradedPreview.score,
        correctCount: gradedPreview.correctCount,
        tabSwitchCount: finalTabSwitchCount,
        submittedAt: finalSubmittedAt,
      },
    });
  }

  const graded = gradeExamAttempt(questions, answersToGrade);

  return NextResponse.json({
    attemptId: attempt.id,
    studentName: attempt.studentName,
    participantNo: attempt.participantNo,
    score: graded.score,
    correctCount: graded.correctCount,
    totalQuestions: graded.totalQuestions,
    passingGrade: exam.passingGrade,
    passed: graded.score >= exam.passingGrade,
    tabSwitchCount: finalTabSwitchCount,
    startedAt: attempt.startedAt.toISOString(),
    submittedAt: (finalSubmittedAt ?? new Date()).toISOString(),
    showDiscussion: exam.showDiscussion,
    topicBreakdown: graded.topicBreakdown,
    review: exam.showDiscussion ? graded.results : [],
  });
}
