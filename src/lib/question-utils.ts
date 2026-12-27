import type { QuestionInput, QuestionType } from "@/lib/exam-schema";

export const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

export interface DbQuestionRow {
  id?: string;
  questionType: string;
  topic: string;
  text: string;
  imageUrl: string | null;
  imagesJson: string | null;
  needsImage: boolean;
  imageHint: string | null;
  optionsJson: string;
  answerIndex: number;
  answerKeyJson: string | null;
  explanation: string | null;
}

export function normalizeQuestionType(raw: unknown): QuestionType {
  if (raw === "MULTIPLE_CHOICE" || raw === "TRUE_FALSE") return raw;
  return "SINGLE_CHOICE";
}

export function getQuestionImages(q: {
  imageUrl?: string | null;
  imageUrls?: string[];
}): string[] {
  const list: string[] = [];
  if (Array.isArray(q.imageUrls)) {
    for (const url of q.imageUrls) {
      const clean = String(url ?? "").trim();
      if (clean && !list.includes(clean)) list.push(clean);
    }
  }
  const single = String(q.imageUrl ?? "").trim();
  if (single && !list.includes(single)) {
    list.unshift(single);
  }
  return list;
}

export function serializeQuestionForDb(q: QuestionInput, order: number) {
  const qType = normalizeQuestionType(q.questionType);
  const images = getQuestionImages(q);
  const optLen = q.options.length;

  let answerIndex = 0;
  let answerKeyJson: string | null = null;

  if (qType === "SINGLE_CHOICE") {
    answerIndex = Math.max(0, Math.min(optLen - 1, Math.round(q.answerIndex)));
  } else if (qType === "MULTIPLE_CHOICE") {
    const cleanIndices = Array.from(
      new Set(
        (q.answerIndices ?? [])
          .map((n) => Math.round(n))
          .filter((n) => n >= 0 && n < optLen)
      )
    ).sort((a, b) => a - b);
    const finalIndices = cleanIndices.length > 0 ? cleanIndices : [0];
    answerIndex = finalIndices[0];
    answerKeyJson = JSON.stringify(finalIndices);
  } else {
    const cleanBools = Array.from({ length: optLen }, (_, i) =>
      Boolean(q.trueFalseAnswers?.[i])
    );
    answerIndex = 0;
    answerKeyJson = JSON.stringify(cleanBools);
  }

  return {
    order,
    questionType: qType,
    topic: q.topic || "Umum",
    text: q.text,
    imageUrl: images[0] ?? null,
    imagesJson: images.length > 0 ? JSON.stringify(images) : null,
    needsImage: images.length > 0 ? false : Boolean(q.needsImage),
    imageHint: q.imageHint || null,
    optionsJson: JSON.stringify(q.options),
    answerIndex,
    answerKeyJson,
    explanation: q.explanation || null,
  };
}

export function hydrateQuestionFromDb(row: DbQuestionRow): QuestionInput {
  const qType = normalizeQuestionType(row.questionType);

  let options: string[] = [];
  try {
    const parsed = JSON.parse(row.optionsJson);
    if (Array.isArray(parsed)) options = parsed.map((o) => String(o));
  } catch {
    options = [];
  }
  if (options.length === 0) options = ["", ""];

  let imageUrls: string[] = [];
  if (row.imagesJson) {
    try {
      const parsed = JSON.parse(row.imagesJson);
      if (Array.isArray(parsed)) {
        imageUrls = parsed.map((u) => String(u).trim()).filter(Boolean);
      }
    } catch {
      imageUrls = [];
    }
  }
  if (imageUrls.length === 0 && row.imageUrl) {
    imageUrls = [row.imageUrl];
  }

  let answerIndex = Math.max(0, Math.min(options.length - 1, row.answerIndex));
  let answerIndices: number[] = [];
  let trueFalseAnswers: boolean[] = [];

  if (qType === "MULTIPLE_CHOICE") {
    try {
      const parsed = row.answerKeyJson ? JSON.parse(row.answerKeyJson) : [];
      if (Array.isArray(parsed)) {
        answerIndices = Array.from(
          new Set(
            parsed
              .map((n) => Number(n))
              .filter((n) => Number.isInteger(n) && n >= 0 && n < options.length)
          )
        ).sort((a, b) => a - b);
      }
    } catch {
      answerIndices = [];
    }
    if (answerIndices.length === 0) answerIndices = [answerIndex];
    answerIndex = answerIndices[0];
  } else if (qType === "TRUE_FALSE") {
    try {
      const parsed = row.answerKeyJson ? JSON.parse(row.answerKeyJson) : [];
      if (Array.isArray(parsed)) {
        trueFalseAnswers = Array.from({ length: options.length }, (_, i) =>
          Boolean(parsed[i])
        );
      }
    } catch {
      trueFalseAnswers = [];
    }
    if (trueFalseAnswers.length !== options.length) {
      trueFalseAnswers = Array.from({ length: options.length }, () => true);
    }
  }

  return {
    ...(row.id ? { id: row.id } : {}),
    questionType: qType,
    topic: row.topic || "Umum",
    text: row.text,
    options,
    answerIndex,
    answerIndices,
    trueFalseAnswers,
    explanation: row.explanation ?? "",
    needsImage: row.needsImage,
    imageHint: row.imageHint ?? "",
    imageUrl: imageUrls[0] ?? null,
    imageUrls,
  };
}

export function formatExcelAnswerKey(q: QuestionInput): string {
  if (q.questionType === "MULTIPLE_CHOICE") {
    return (q.answerIndices ?? [])
      .map((idx) => OPTION_LETTERS[idx] ?? String(idx + 1))
      .join(",");
  }
  if (q.questionType === "TRUE_FALSE") {
    return (q.trueFalseAnswers ?? []).map((b) => (b ? "B" : "S")).join(",");
  }
  return OPTION_LETTERS[q.answerIndex] ?? "A";
}
