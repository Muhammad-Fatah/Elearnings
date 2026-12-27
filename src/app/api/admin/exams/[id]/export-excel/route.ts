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

  const hydratedQuestions = exam.questions.map(hydrateQuestionFromDb);
  const maxOptions = Math.min(
    8,
    Math.max(5, ...hydratedQuestions.map((q) => q.options.length))
  );
  const optionLetters = ["A", "B", "C", "D", "E", "F", "G", "H"];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CBT-Web";

  const sheet = workbook.addWorksheet("Soal");
  sheet.columns = [
    { header: "No", key: "no", width: 6 },
    { header: "Tipe Soal", key: "questionType", width: 16 },
    { header: "Topik", key: "topic", width: 22 },
    { header: "Pertanyaan", key: "text", width: 52 },
    ...Array.from({ length: maxOptions }, (_, i) => ({
      header: `Opsi ${optionLetters[i]}`,
      key: `opt${optionLetters[i]}`,
      width: i < 4 ? 26 : 22,
    })),
    { header: "Kunci", key: "answer", width: 14 },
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

  hydratedQuestions.forEach((q, idx) => {
    const rowData: Record<string, string | number> = {
      no: idx + 1,
      questionType: TYPE_LABELS[q.questionType] ?? "PG",
      topic: q.topic,
      text: q.text,
      answer: formatExcelAnswerKey(q),
      explanation: q.explanation ?? "",
    };
    for (let i = 0; i < maxOptions; i++) {
      rowData[`opt${optionLetters[i]}`] = q.options[i] ?? "";
    }
    sheet.addRow(rowData);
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
