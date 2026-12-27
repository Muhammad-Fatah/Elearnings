import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import { examImportSchema } from "@/lib/exam-schema";
import { serializeQuestionForDb } from "@/lib/question-utils";

function generateCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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

    const code = customCode || generateCode();

    const existing = await prisma.exam.findUnique({ where: { code } });
    if (existing) {
      return NextResponse.json(
        {
          error: `Kode ujian "${code}" sudah digunakan. Ganti dengan kode lain.`,
        },
        { status: 409 }
      );
    }

    const rawStatus = String(body?.status ?? "PUBLISHED").toUpperCase();
    const status =
      rawStatus === "DRAFT" || rawStatus === "CLOSED" ? rawStatus : "PUBLISHED";

    const { meta, questions } = parsed.data;

    const exam = await prisma.exam.create({
      data: {
        code,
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
        authorId: session.userId,
        questions: {
          create: questions.map((q, idx) =>
            serializeQuestionForDb(q, idx + 1)
          ),
        },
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

    return NextResponse.json(exam, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: "Gagal menyimpan paket ujian ke database." },
      { status: 500 }
    );
  }
}
