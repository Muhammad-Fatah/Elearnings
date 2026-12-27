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
  let persistedScore: number | null = attempt.score;
  let persistedCorrectCount: number | null = attempt.correctCount;

  const parseStoredAnswers = (raw: string): AnswerMap => {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as AnswerMap;
      }
    } catch {
      // Abaikan JSON rusak
    }
    return {};
  };

  if (attempt.submittedAt) {
    // Idempoten: jika sudah pernah submit, baca jawaban yang tersimpan di DB
    answersToGrade = parseStoredAnswers(attempt.answersJson);
  } else {
    if (exam.status !== "PUBLISHED") {
      return NextResponse.json(
        {
          error:
            "Sesi ujian ini sudah ditutup oleh pengajar sehingga jawaban tidak dapat dikumpulkan.",
        },
        { status: 403 }
      );
    }

    // Validasi batas waktu server (dengan grace period 2 menit untuk latensi jaringan/auto-submit)
    const GRACE_PERIOD_MS = 2 * 60 * 1000;
    const deadlineMs =
      attempt.startedAt.getTime() +
      exam.durationMinutes * 60 * 1000 +
      GRACE_PERIOD_MS;
    if (Date.now() > deadlineMs) {
      return NextResponse.json(
        {
          error:
            "Batas waktu pengerjaan ujian telah berakhir. Jawaban melewati tenggat waktu server.",
        },
        { status: 403 }
      );
    }

    const rawAnswers = body?.answers;
    if (
      rawAnswers &&
      typeof rawAnswers === "object" &&
      !Array.isArray(rawAnswers)
    ) {
      answersToGrade = rawAnswers as AnswerMap;
    }

    const rawTabs = Number(body?.tabSwitchCount ?? 0);
    finalTabSwitchCount =
      Number.isFinite(rawTabs) && rawTabs >= 0
        ? Math.min(999, Math.round(rawTabs))
        : 0;

    const gradedPreview = gradeExamAttempt(questions, answersToGrade);
    finalSubmittedAt = new Date();

    // Atomic update untuk mencegah race condition double-submit
    const updateRes = await prisma.attempt.updateMany({
      where: { id: attempt.id, submittedAt: null },
      data: {
        answersJson: JSON.stringify(answersToGrade),
        score: gradedPreview.score,
        correctCount: gradedPreview.correctCount,
        tabSwitchCount: finalTabSwitchCount,
        submittedAt: finalSubmittedAt,
      },
    });

    if (updateRes.count === 0) {
      const latest = await prisma.attempt.findUnique({
        where: { id: attempt.id },
      });
      if (latest) {
        answersToGrade = parseStoredAnswers(latest.answersJson);
        finalTabSwitchCount = latest.tabSwitchCount;
        finalSubmittedAt = latest.submittedAt;
        persistedScore = latest.score;
        persistedCorrectCount = latest.correctCount;
      }
    } else {
      persistedScore = gradedPreview.score;
      persistedCorrectCount = gradedPreview.correctCount;
    }
  }

  const graded = gradeExamAttempt(questions, answersToGrade);
  const finalScore = persistedScore ?? graded.score;
  const finalCorrectCount = persistedCorrectCount ?? graded.correctCount;

  return NextResponse.json({
    attemptId: attempt.id,
    studentName: attempt.studentName,
    participantNo: attempt.participantNo,
    score: finalScore,
    correctCount: finalCorrectCount,
    totalQuestions: graded.totalQuestions,
    passingGrade: exam.passingGrade,
    passed: finalScore >= exam.passingGrade,
    tabSwitchCount: finalTabSwitchCount,
    startedAt: attempt.startedAt.toISOString(),
    submittedAt: (finalSubmittedAt ?? new Date()).toISOString(),
    showDiscussion: exam.showDiscussion,
    topicBreakdown: graded.topicBreakdown,
    review: exam.showDiscussion ? graded.results : [],
  });
}
