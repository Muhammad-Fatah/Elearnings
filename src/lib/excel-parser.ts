import ExcelJS from "exceljs";
import sharp from "sharp";
import { saveUploadBuffer } from "@/lib/upload-storage";
import type { ExamImportPayload, QuestionType } from "@/lib/exam-schema";
import {
  parseOptionIndicesFromRaw,
  parseTrueFalseSequence,
} from "@/lib/answer-key-utils";

export type ExcelParseResult =
  | {
      isTemplate: true;
      payload: ExamImportPayload;
      embeddedImageCount: number;
    }
  | {
      isTemplate: false;
      markdownText: string;
    };

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText
        .map((part) => part.text ?? "")
        .join("")
        .trim();
    }
    if ("result" in value && value.result !== undefined) {
      return String(value.result).trim();
    }
    if ("text" in value && typeof value.text === "string") {
      return value.text.trim();
    }
  }
  return String(value).trim();
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function detectRowTypeAndKey(
  rawType: string,
  rawAnswer: string,
  options: string[],
  originalLetters: string[]
): {
  questionType: QuestionType;
  answerIndex: number;
  answerIndices: number[];
  trueFalseAnswers: boolean[];
} {
  const optionCount = options.length;
  const normType = rawType.toLowerCase().replace(/[^a-z]/g, "");

  const explicitTrueFalse =
    normType.includes("benarsalah") ||
    normType.includes("truefalse") ||
    normType.includes("sesuaitidaksesuai") ||
    normType === "bs" ||
    normType === "tf";

  const explicitMultiple =
    normType.includes("kompleks") ||
    normType.includes("multiple") ||
    normType === "mcma" ||
    normType === "pgk";

  const explicitSingle =
    !explicitMultiple &&
    !explicitTrueFalse &&
    (normType === "pg" ||
      normType === "pgt" ||
      normType.includes("pilihanganda") ||
      normType.includes("single"));

  const tfExact = parseTrueFalseSequence(rawAnswer, optionCount);
  const tfAny = tfExact ?? parseTrueFalseSequence(rawAnswer);
  const parsedIndices = parseOptionIndicesFromRaw(
    rawAnswer,
    options,
    originalLetters
  );

  let questionType: QuestionType = "SINGLE_CHOICE";
  if (explicitTrueFalse) {
    questionType = "TRUE_FALSE";
  } else if (explicitMultiple) {
    questionType = "MULTIPLE_CHOICE";
  } else if (explicitSingle) {
    questionType = "SINGLE_CHOICE";
  } else if (
    tfExact &&
    tfExact.length >= 2 &&
    // Avoid misclassifying "B, C" or "A, B" as T/F; "B, B" with no S/Benar/Salah is ambiguous,
    // so require at least one unambiguous T/F token unless rawAnswer explicitly says Benar/Salah/Sesuai/Ya/Tidak/S/T/F
    (/\b(?:BENAR|SALAH|SESUAI|TIDAK|YA|TRUE|FALSE|TS|S|T|F)\b/i.test(
      rawAnswer
    ) ||
      /^[BS]{2,}$/i.test(rawAnswer.trim()))
  ) {
    questionType = "TRUE_FALSE";
  } else if (parsedIndices.length >= 2) {
    questionType = "MULTIPLE_CHOICE";
  }

  if (questionType === "TRUE_FALSE") {
    const bools = Array.from({ length: optionCount }, (_, i) =>
      tfAny && i < tfAny.length ? tfAny[i] : false
    );
    return {
      questionType: "TRUE_FALSE",
      answerIndex: 0,
      answerIndices: [],
      trueFalseAnswers: bools,
    };
  }

  if (questionType === "MULTIPLE_CHOICE") {
    const finalIndices = parsedIndices.length > 0 ? parsedIndices : [0];
    return {
      questionType: "MULTIPLE_CHOICE",
      answerIndex: finalIndices[0],
      answerIndices: finalIndices,
      trueFalseAnswers: [],
    };
  }

  return {
    questionType: "SINGLE_CHOICE",
    answerIndex: parsedIndices[0] ?? 0,
    answerIndices: [],
    trueFalseAnswers: [],
  };
}

function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const firstLine = text.split("\n")[0] ?? "";
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const delimiter = semiCount > commaCount ? ";" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

type ColumnMap = {
  questionType: number;
  topic: number;
  text: number;
  optA: number;
  optB: number;
  optC: number;
  optD: number;
  optE: number;
  optF: number;
  optG: number;
  optH: number;
  answer: number;
  explanation: number;
};

function detectTemplateColumns(headers: string[]): ColumnMap | null {
  const norm = headers.map(normalizeHeader);
  const findCol = (aliases: string[]) =>
    norm.findIndex((h) => aliases.includes(h));

  const text = findCol(["pertanyaan", "soal", "question", "tekssoal"]);
  const optA = findCol(["opsia", "pilihana", "pernyataan1", "a", "optiona"]);
  const optB = findCol(["opsib", "pilihanb", "pernyataan2", "b", "optionb"]);
  const answer = findCol([
    "kunci",
    "kuncijawaban",
    "jawaban",
    "answer",
    "correct",
  ]);

  if (text === -1 || optA === -1 || optB === -1 || answer === -1) {
    return null;
  }

  return {
    questionType: findCol(["tipesoal", "tipe", "jenissoal", "type"]),
    topic: findCol(["topik", "topic", "materi", "bab"]),
    text,
    optA,
    optB,
    optC: findCol(["opsic", "pilihanc", "pernyataan3", "c", "optionc"]),
    optD: findCol(["opsid", "pilihand", "pernyataan4", "d", "optiond"]),
    optE: findCol(["opsie", "pilihane", "pernyataan5", "e", "optione"]),
    optF: findCol(["opsif", "pilihanf", "pernyataan6", "f", "optionf"]),
    optG: findCol(["opsig", "pilihang", "pernyataan7", "g", "optiong"]),
    optH: findCol(["opsih", "pilihanh", "pernyataan8", "h", "optionh"]),
    answer,
    explanation: findCol(["pembahasan", "penjelasan", "explanation"]),
  };
}

function rowsToMarkdown(sheetName: string, rows: string[][]): string {
  const cleanRows = rows.filter((r) => r.some((c) => c.length > 0));
  if (cleanRows.length === 0) return "";
  const maxCols = Math.max(...cleanRows.map((r) => r.length));
  const lines = [`### Sheet: ${sheetName}`];

  cleanRows.forEach((r, idx) => {
    const padded = Array.from({ length: maxCols }, (_, c) =>
      (r[c] ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")
    );
    lines.push(`| ${padded.join(" | ")} |`);
    if (idx === 0) {
      lines.push(`| ${Array(maxCols).fill("---").join(" | ")} |`);
    }
  });
  return lines.join("\n");
}

export async function parseSpreadsheetFile(
  buffer: Buffer,
  filename: string
): Promise<ExcelParseResult> {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const baseTitle =
    filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() ||
    "Paket Ujian CBT";

  if (ext === "csv") {
    const rows = parseCsvRows(buffer.toString("utf-8"));
    if (rows.length >= 2) {
      const colMap = detectTemplateColumns(rows[0]);
      if (colMap) {
        const questions = buildQuestionsFromRows(rows.slice(1), colMap);
        if (questions.length > 0) {
          return {
            isTemplate: true,
            embeddedImageCount: 0,
            payload: {
              meta: {
                title: baseTitle,
                subject: "Umum",
                level: "Umum",
                durationMinutes: 60,
                passingGrade: 75,
                allowShuffle: true,
                showDiscussion: true,
                mode: "PRACTICE",
              },
              questions,
            },
          };
        }
      }
    }
    return {
      isTemplate: false,
      markdownText: rowsToMarkdown(filename, rows),
    };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]
  );

  const primarySheet =
    workbook.worksheets.find((ws) => ws.name.toLowerCase().includes("soal")) ??
    workbook.worksheets[0];

  if (!primarySheet) {
    return { isTemplate: false, markdownText: "" };
  }

  const readSheetRowsWithNumbers = (
    ws: ExcelJS.Worksheet
  ): Array<{ rowNumber: number; values: string[] }> => {
    const out: Array<{ rowNumber: number; values: string[] }> = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const vals: string[] = [];
      const colCount = Math.max(row.cellCount, ws.columnCount);
      for (let c = 1; c <= colCount; c++) {
        vals.push(cellToString(row.getCell(c).value));
      }
      if (vals.some((v) => v.length > 0)) {
        out.push({ rowNumber, values: vals });
      }
    });
    return out;
  };

  const primaryEntries = readSheetRowsWithNumbers(primarySheet);
  const colMap =
    primaryEntries.length >= 2
      ? detectTemplateColumns(primaryEntries[0].values)
      : null;

  if (colMap) {
    const headerRowNumber = primaryEntries[0].rowNumber;
    const rowImages = new Map<number, string[]>();
    let embeddedImageCount = 0;

    for (const imgRef of primarySheet.getImages()) {
      try {
        const media = workbook.getImage(Number(imgRef.imageId));
        if (!media?.buffer) continue;
        const rowIndex1Based = Math.floor(imgRef.range.tl.nativeRow) + 1;
        if (rowIndex1Based <= headerRowNumber) continue;

        const webpBuf = await sharp(Buffer.from(media.buffer))
          .resize({ width: 1200, withoutEnlargement: true })
          .webp({ quality: 88 })
          .toBuffer();

        const saved = await saveUploadBuffer(webpBuf, {
          prefix: "xls",
          ext: "webp",
        });
        const list = rowImages.get(rowIndex1Based) ?? [];
        list.push(saved.url);
        rowImages.set(rowIndex1Based, list);
        embeddedImageCount++;
      } catch {
        // Lewati gambar yang tidak valid
      }
    }

    const dataEntries = primaryEntries.slice(1);
    const questions = buildQuestionsFromRows(
      dataEntries.map((e) => e.values),
      colMap,
      dataEntries.map((e) => e.rowNumber),
      rowImages
    );

    if (questions.length > 0) {
      const meta = extractMetaSheet(workbook, baseTitle);
      return {
        isTemplate: true,
        embeddedImageCount,
        payload: { meta, questions },
      };
    }
  }

  const parts: string[] = [];
  for (const ws of workbook.worksheets) {
    const md = rowsToMarkdown(
      ws.name,
      readSheetRowsWithNumbers(ws).map((e) => e.values)
    );
    if (md) parts.push(md);
  }
  return {
    isTemplate: false,
    markdownText: parts.join("\n\n"),
  };
}

function buildQuestionsFromRows(
  dataRows: string[][],
  colMap: ColumnMap,
  rowNumbers?: number[],
  rowImages?: Map<number, string[]>
): ExamImportPayload["questions"] {
  const questions: ExamImportPayload["questions"] = [];

  dataRows.forEach((row, idx) => {
    const text = (row[colMap.text] ?? "").trim();
    const optionEntries: Array<{ letter: string; text: string }> = [
      { letter: "A", text: (row[colMap.optA] ?? "").trim() },
      { letter: "B", text: (row[colMap.optB] ?? "").trim() },
      { letter: "C", text: (colMap.optC >= 0 ? row[colMap.optC] : "")?.trim() ?? "" },
      { letter: "D", text: (colMap.optD >= 0 ? row[colMap.optD] : "")?.trim() ?? "" },
      { letter: "E", text: (colMap.optE >= 0 ? row[colMap.optE] : "")?.trim() ?? "" },
      { letter: "F", text: (colMap.optF >= 0 ? row[colMap.optF] : "")?.trim() ?? "" },
      { letter: "G", text: (colMap.optG >= 0 ? row[colMap.optG] : "")?.trim() ?? "" },
      { letter: "H", text: (colMap.optH >= 0 ? row[colMap.optH] : "")?.trim() ?? "" },
    ].filter((entry) => entry.text.length > 0);

    const rawOpts = optionEntries.map((e) => e.text);
    const originalLetters = optionEntries.map((e) => e.letter);

    if (!text || rawOpts.length < 1) return;

    const rawType =
      colMap.questionType >= 0 ? (row[colMap.questionType] ?? "") : "";
    const rawAnswer = row[colMap.answer] ?? "A";
    const resolved = detectRowTypeAndKey(
      rawType,
      rawAnswer,
      rawOpts,
      originalLetters
    );

    if (resolved.questionType !== "TRUE_FALSE" && rawOpts.length < 2) return;

    const excelRowNum = rowNumbers?.[idx];
    const imageUrls =
      excelRowNum && rowImages ? (rowImages.get(excelRowNum) ?? []) : [];

    questions.push({
      questionType: resolved.questionType,
      topic:
        colMap.topic >= 0 && row[colMap.topic]?.trim()
          ? row[colMap.topic].trim()
          : "Umum",
      text,
      options: rawOpts,
      answerIndex: resolved.answerIndex,
      answerIndices: resolved.answerIndices,
      trueFalseAnswers: resolved.trueFalseAnswers,
      explanation:
        colMap.explanation >= 0 ? (row[colMap.explanation] ?? "").trim() : "",
      needsImage: false,
      imageHint: "",
      imageUrl: imageUrls[0] ?? null,
      imageUrls,
    });
  });

  return questions;
}

function extractMetaSheet(
  workbook: ExcelJS.Workbook,
  fallbackTitle: string
): ExamImportPayload["meta"] {
  const meta: ExamImportPayload["meta"] = {
    title: fallbackTitle,
    subject: "Umum",
    level: "Umum",
    durationMinutes: 60,
    passingGrade: 75,
    allowShuffle: true,
    showDiscussion: true,
    mode: "PRACTICE",
  };

  const infoSheet = workbook.worksheets.find((ws) => {
    const name = ws.name.toLowerCase();
    return name.includes("info") || name.includes("meta");
  });

  if (!infoSheet) return meta;

  infoSheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const key = cellToString(row.getCell(1).value).toLowerCase();
    const val = cellToString(row.getCell(2).value);
    if (!val) return;

    if (key.includes("judul") || key.includes("title")) meta.title = val;
    else if (key.includes("pelajaran") || key.includes("mapel"))
      meta.subject = val;
    else if (key.includes("tingkat") || key.includes("kelas")) meta.level = val;
    else if (key.includes("durasi") || key.includes("waktu")) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 1 && n <= 300)
        meta.durationMinutes = Math.round(n);
    } else if (key.includes("kkm") || key.includes("passing")) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0 && n <= 100)
        meta.passingGrade = Math.round(n);
    }
  });

  return meta;
}
