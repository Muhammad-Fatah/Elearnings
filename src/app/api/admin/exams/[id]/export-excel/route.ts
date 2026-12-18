import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth";
import {
  formatExcelAnswerKey,
  hydrateQuestionFromDb,
} from "@/lib/question-utils";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const TYPE_LABELS: Record<string, string> = {
  SINGLE_CHOICE: "PG",
  MULTIPLE_CHOICE: "PG Kompleks",
  TRUE_FALSE: "Benar/Salah",
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const exam = await prisma.exam.findFirst({
    where: { id, authorId: session.userId },
    include: { questions: { orderBy: { order: "asc" } } },
  });

  if (!exam) {
    return NextResponse.json(
      { error: "Paket ujian tidak ditemukan." },
      { status: 404 }
    );
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CBT-Web";

  const sheet = workbook.addWorksheet("Soal");
  sheet.columns = [
    { header: "No", key: "no", width: 6 },
    { header: "Tipe Soal", key: "questionType", width: 16 },
    { header: "Topik", key: "topic", width: 22 },
    { header: "Pertanyaan", key: "text", width: 52 },
    { header: "Opsi A", key: "optA", width: 26 },
    { header: "Opsi B", key: "optB", width: 26 },
    { header: "Opsi C", key: "optC", width: 26 },
    { header: "Opsi D", key: "optD", width: 26 },
    { header: "Opsi E", key: "optE", width: 22 },
    { header: "Kunci", key: "answer", width: 12 },
    { header: "Pembahasan", key: "explanation", width: 44 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E3A8A" },
  };
  headerRow.height = 24;

  exam.questions.forEach((rawQ, idx) => {
    const q = hydrateQuestionFromDb(rawQ);
    sheet.addRow({
      no: idx + 1,
      questionType: TYPE_LABELS[q.questionType] ?? "PG",
      topic: q.topic,
      text: q.text,
      optA: q.options[0] ?? "",
      optB: q.options[1] ?? "",
      optC: q.options[2] ?? "",
      optD: q.options[3] ?? "",
      optE: q.options[4] ?? "",
      answer: formatExcelAnswerKey(q),
      explanation: q.explanation ?? "",
    });
  });

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      row.alignment = { vertical: "top", wrapText: true };
    }
  });

  const infoSheet = workbook.addWorksheet("Info Ujian");
  infoSheet.columns = [
    { header: "Pengaturan", key: "key", width: 24 },
    { header: "Nilai", key: "value", width: 42 },
  ];
  infoSheet.getRow(1).font = { bold: true };
  infoSheet.addRows([
    { key: "Judul Ujian", value: exam.title },
    { key: "Mata Pelajaran", value: exam.subject },
    { key: "Tingkat", value: exam.level },
    { key: "Durasi (Menit)", value: exam.durationMinutes },
    { key: "KKM", value: exam.passingGrade },
    { key: "Kode Ruang", value: exam.code },
  ]);

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  const safeName = exam.code.toLowerCase().replace(/[^a-z0-9_-]/g, "");

  return new NextResponse(new Uint8Array(arrayBuffer as ArrayBuffer), {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="soal-${safeName}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
