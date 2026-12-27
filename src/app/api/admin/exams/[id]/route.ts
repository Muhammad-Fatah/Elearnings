import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { examImportSchema } from "@/lib/exam-schema";
import {
  hydrateQuestionFromDb,
  serializeQuestionForDb,
} from "@/lib/question-utils";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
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

  return NextResponse.json({
    id: exam.id,
    code: exam.code,
    status: exam.status,
    meta: {
      title: exam.title,
      subject: exam.subject,
      level: exam.level,
      durationMinutes: exam.durationMinutes,
      passingGrade: exam.passingGrade,
      allowShuffle: exam.allowShuffle,
      showDiscussion: exam.showDiscussion,
      mode: exam.mode === "EXAM" ? "EXAM" : "PRACTICE",
    },
    questions: exam.questions.map(hydrateQuestionFromDb),
  });
}

export async function PUT(request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const existing = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
  });
  if (!existing) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  try {
    const body = await request.json();
    const parsed = examImportSchema.safeParse(body);

    if (!parsed.success) {
      const details = parsed.error.issues.map(
        (i) => `${i.path.join(".") || "root"}: ${i.message}`
      );
      return NextResponse.json(
        { error: "Data ujian tidak valid.", details },
        { status: 400 }
      );
    }

    const customCode = String(body?.code ?? "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "");
    const nextCode = customCode || existing.code;

    if (nextCode !== existing.code) {
      const conflict = await prisma.exam.findUnique({
        where: { code: nextCode },
      });
      if (conflict) {
        return NextResponse.json(
          {
            error: `Kode ruang "${nextCode}" sudah digunakan paket lain.`,
          },
          { status: 409 }
        );
      }
    }

    const rawStatus = String(body?.status ?? existing.status).toUpperCase();
    const status =
      rawStatus === "DRAFT" || rawStatus === "CLOSED" ? rawStatus : "PUBLISHED";

    const { meta, questions } = parsed.data;

    const updated = await prisma.$transaction(async (tx) => {
      const existingQuestions = await tx.question.findMany({
        where: { examId: id },
        select: { id: true },
      });
      const existingIdSet = new Set(existingQuestions.map((q) => q.id));
      const keptIds = new Set<string>();

      for (let idx = 0; idx < questions.length; idx++) {
        const q = questions[idx];
        const serialized = serializeQuestionForDb(q, idx + 1);

        if (q.id && existingIdSet.has(q.id) && !keptIds.has(q.id)) {
          keptIds.add(q.id);
          await tx.question.update({
            where: { id: q.id },
            data: serialized,
          });
        } else {
          const created = await tx.question.create({
            data: {
              examId: id,
              ...serialized,
            },
            select: { id: true },
          });
          keptIds.add(created.id);
        }
      }

      const idsToDelete = [...existingIdSet].filter(
        (qid) => !keptIds.has(qid)
      );
      if (idsToDelete.length > 0) {
        await tx.question.deleteMany({
          where: { id: { in: idsToDelete }, examId: id },
        });
      }

      return tx.exam.update({
        where: { id },
        data: {
          code: nextCode,
          title: meta.title,
          subject: meta.subject,
          level: meta.level,
          durationMinutes: meta.durationMinutes,
          passingGrade: meta.passingGrade,
          allowShuffle: meta.allowShuffle,
          showDiscussion: meta.showDiscussion,
          mode: meta.mode,
          status,
          isActive: status === "PUBLISHED",
        },
        select: {
          id: true,
          code: true,
          status: true,
          questions: {
            orderBy: { order: "asc" },
            select: { id: true, order: true },
          },
        },
      });
    });

    return NextResponse.json(updated);
  } catch {
    return NextResponse.json(
      { error: "Gagal memperbarui paket ujian." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const existing = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: { _count: { select: { questions: true } } },
  });
  if (!existing) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const rawStatus = String(body?.status ?? "").toUpperCase();
  if (!["DRAFT", "PUBLISHED", "CLOSED"].includes(rawStatus)) {
    return NextResponse.json({ error: "Status tidak valid." }, { status: 400 });
  }

  if (rawStatus === "PUBLISHED" && existing._count.questions === 0) {
    return NextResponse.json(
      { error: "Paket ujian minimal harus memiliki 1 soal sebelum diterbitkan." },
      { status: 400 }
    );
  }

  const updated = await prisma.exam.update({
    where: { id },
    data: {
      status: rawStatus,
      isActive: rawStatus === "PUBLISHED",
    },
    select: { id: true, code: true, status: true, isActive: true },
  });

  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const existing = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
  });
  if (!existing) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  await prisma.exam.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}
