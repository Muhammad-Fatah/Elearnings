import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hydrateQuestionFromDb } from "@/lib/question-utils";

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

  if (exam.status !== "PUBLISHED") {
    return NextResponse.json(
      { error: "Ujian ini sedang tidak aktif atau sudah ditutup." },
      { status: 403 }
    );
  }

  if (exam.questions.length === 0) {
    return NextResponse.json(
      { error: "Paket ujian ini belum memiliki soal." },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const studentName = String(body?.studentName ?? "").trim();
  const participantNo = String(body?.participantNo ?? "").trim();
  const resumeAttemptId = String(body?.attemptId ?? "").trim();

  if (!studentName || !participantNo) {
    return NextResponse.json(
      { error: "Nama lengkap dan nomor peserta / kelas wajib diisi." },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const durationMs = exam.durationMinutes * 60 * 1000;
  const isExpired = (startedAt: Date) =>
    nowMs >= startedAt.getTime() + durationMs;

  let attempt = null;

  // 1. Coba pulihkan sesi yang masih berjalan jika ada attemptId tersimpan
  if (resumeAttemptId) {
    const existing = await prisma.attempt.findFirst({
      where: {
        id: resumeAttemptId,
        examId: exam.id,
      },
    });
    if (existing) {
      if (existing.submittedAt !== null) {
        if (exam.mode === "EXAM") {
          return NextResponse.json(
            {
              error:
                "Sesi ujian ini sudah selesai dikumpulkan. Mode Ujian hanya mengizinkan 1 kali pengerjaan.",
              expired: true,
            },
            { status: 409 }
          );
        }
      } else if (isExpired(existing.startedAt)) {
        return NextResponse.json(
          {
            error:
              "Waktu pengerjaan sesi sebelumnya telah habis. Silakan mulai sesi baru atau hubungi pengajar.",
            expired: true,
          },
          { status: 410 }
        );
      } else {
        attempt = existing;
      }
    }
  }

  // 2. Aturan Mode Ujian (1x kirim per nomor peserta)
  if (!attempt && exam.mode === "EXAM") {
    const previousAttempts = await prisma.attempt.findMany({
      where: { examId: exam.id },
      orderBy: { startedAt: "desc" },
    });

    const normNo = participantNo.toLowerCase();
    const normName = studentName.toLowerCase();

    const matchedSubmitted = previousAttempts.find(
      (a) =>
        a.participantNo.trim().toLowerCase() === normNo &&
        a.submittedAt !== null
    );
    if (matchedSubmitted) {
      return NextResponse.json(
        {
          error:
            "Nomor peserta ini sudah menyelesaikan ujian. Mode Ujian hanya mengizinkan 1 kali pengerjaan.",
        },
        { status: 409 }
      );
    }

    const matchedOngoing = previousAttempts.find(
      (a) =>
        a.participantNo.trim().toLowerCase() === normNo &&
        a.submittedAt === null
    );
    if (matchedOngoing) {
      if (matchedOngoing.studentName.trim().toLowerCase() !== normName) {
        return NextResponse.json(
          {
            error:
              "Nomor peserta ini sedang aktif digunakan oleh peserta lain. Pastikan nama lengkap sesuai atau hubungi pengajar.",
          },
          { status: 409 }
        );
      }

      if (isExpired(matchedOngoing.startedAt)) {
        return NextResponse.json(
          {
            error:
              "Waktu pengerjaan untuk nomor peserta ini telah habis. Hubungi pengajar jika memerlukan sesi ulang.",
            expired: true,
          },
          { status: 410 }
        );
      }

      attempt = matchedOngoing;
    }
  }

  // 3. Buat sesi baru di database
  if (!attempt) {
    attempt = await prisma.attempt.create({
      data: {
        examId: exam.id,
        studentName,
        participantNo,
      },
    });
  }

  const startedAtMs = attempt.startedAt.getTime();
  const expiresAtMs = startedAtMs + durationMs;

  // Sanitasi soal: TIDAK mengirim answerIndex, answerKeyJson, ataupun explanation
  const sanitizedQuestions = exam.questions.map((row) => {
    const hydrated = hydrateQuestionFromDb(row);
    return {
      id: row.id,
      order: row.order,
      questionType: hydrated.questionType,
      topic: hydrated.topic,
      text: hydrated.text,
      imageUrls: hydrated.imageUrls,
      options: hydrated.options,
    };
  });

  return NextResponse.json({
    attemptId: attempt.id,
    studentName: attempt.studentName,
    participantNo: attempt.participantNo,
    startedAt: attempt.startedAt.toISOString(),
    serverNow: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    tabSwitchCount: attempt.tabSwitchCount,
    questions: sanitizedQuestions,
  });
}
