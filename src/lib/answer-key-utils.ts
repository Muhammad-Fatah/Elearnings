import type { QuestionType } from "@/lib/exam-schema";
import { OPTION_LETTERS } from "@/lib/question-utils";

export interface StructuredAnswerKeyEntry {
  sourceNumber: string;
  questionType?: QuestionType | "UNKNOWN";
  rawKey: string;
  answerLetters?: string[];
  trueFalseAnswers?: boolean[];
  note?: string;
}

export interface AnswerKeyEnvelope {
  version: 1;
  entries: StructuredAnswerKeyEntry[];
  rawText: string;
  sourceSummary: string;
}

const LETTER_TO_INDEX: Record<string, number> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  G: 6,
  H: 7,
};

const INDONESIAN_ORDINAL_TO_INDEX: Record<string, number> = {
  PERTAMA: 0,
  KESATU: 0,
  SATU: 0,
  KEDUA: 1,
  DUA: 1,
  KETIGA: 2,
  TIGA: 2,
  KEEMPAT: 3,
  EMPAT: 3,
  KELIMA: 4,
  LIMA: 4,
  KEENAM: 5,
  ENAM: 5,
  KETUJUH: 6,
  TUJUH: 6,
  KEDELAPAN: 7,
  DELAPAN: 7,
};

export function normalizeSourceNumber(raw: unknown): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^(?:nomor|no\.?|soal|angka|#)\s*/i, "")
    .replace(/[.):]+$/g, "")
    .trim();

  if (!cleaned) return "";
  if (/^\d+$/.test(cleaned)) {
    return String(Number(cleaned));
  }
  return cleaned.toUpperCase();
}

function normalizeComparableText(text: string): string {
  return text
    .toLowerCase()
    .replace(/^[a-h]\s*[.)]\s*/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Parses True/False answer sequences from Indonesian and English notations:
 * - "B, S, B" / "B-S-B" / "BSB" / "Benar, Salah, Benar"
 * - "Sesuai, Tidak Sesuai, Sesuai" / "S, TS, S"
 * - "Ya, Tidak, Ya" / "Tepat, Tidak Tepat" / "Setuju, Tidak Setuju"
 * - "1. Benar, 2. Salah, 3. Benar"
 */
export function parseTrueFalseSequence(
  raw: string,
  expectedCount?: number
): boolean[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip common prefix like "Kunci:" or "Jawaban:"
  const stripped = trimmed
    .replace(/^(?:kunci\s*jawaban|kunci|jawaban)\s*[:=-]?\s*/i, "")
    .trim();
  if (!stripped) return null;

  const upper = stripped.toUpperCase();

  // Detect whether this uses "Sesuai / Tidak Sesuai" (S / TS) semantics
  const usesSesuaiScheme =
    /\bTIDAK\s+SESUAI\b/.test(upper) ||
    /\bSESUAI\b/.test(upper) ||
    /\bTS\b/.test(upper);

  // Replace multi-word phrases with canonical markers BEFORE splitting
  let normalized = upper
    .replace(/\bTIDAK\s+SESUAI\b/g, " __FALSE__ ")
    .replace(/\bTIDAK\s+BENAR\b/g, " __FALSE__ ")
    .replace(/\bTIDAK\s+TEPAT\b/g, " __FALSE__ ")
    .replace(/\bTIDAK\s+SETUJU\b/g, " __FALSE__ ")
    .replace(/\bKURANG\s+TEPAT\b/g, " __FALSE__ ")
    .replace(/\bBUKAN\b/g, " __FALSE__ ")
    .replace(/\bSESUAI\b/g, " __TRUE__ ")
    .replace(/\bBENAR\b/g, " __TRUE__ ")
    .replace(/\bTEPAT\b/g, " __TRUE__ ")
    .replace(/\bSETUJU\b/g, " __TRUE__ ")
    .replace(/\bSALAH\b/g, " __FALSE__ ")
    .replace(/\bTRUE\b/g, " __TRUE__ ")
    .replace(/\bFALSE\b/g, " __FALSE__ ")
    .replace(/\bTIDAK\b/g, " __FALSE__ ")
    .replace(/\bYA\b/g, " __TRUE__ ")
    .replace(/\bTS\b/g, " __FALSE__ ");

  // Remove numbering markers like "1.", "(1)", "1)", "Pernyataan 1:"
  normalized = normalized
    .replace(/\bPERNYATAAN\s*\d+\s*[:=.-]?/g, " ")
    .replace(/\(\s*\d+\s*\)/g, " ")
    .replace(/\b\d+\s*[.):-]\s*/g, " ");

  const rawTokens = normalized
    .split(/[,;/|\-\s]+/)
    .map((t) => t.replace(/[^A-Z0-9_]/g, "").trim())
    .filter(Boolean)
    .filter((t) => t !== "DAN" && t !== "SERTA");

  if (rawTokens.length === 0) return null;

  // Compact contiguous shorthand like "BSB", "BBS", "TFT"
  if (
    rawTokens.length === 1 &&
    rawTokens[0].length >= 2 &&
    /^[BSTF]+$/.test(rawTokens[0])
  ) {
    const chars = rawTokens[0].split("");
    const hasTF = chars.some((c) => c === "T" || c === "F");
    const hasBS = chars.some((c) => c === "B" || c === "S");
    if (hasTF && !hasBS) {
      const result = chars.map((c) => c === "T");
      if (!expectedCount || result.length === expectedCount) return result;
    } else if (hasBS && !hasTF) {
      const result = chars.map((c) => c === "B");
      if (!expectedCount || result.length === expectedCount) return result;
    }
  }

  const bools: boolean[] = [];
  for (const tok of rawTokens) {
    if (tok === "__TRUE__" || tok === "T" || tok === "1") {
      bools.push(true);
    } else if (tok === "__FALSE__" || tok === "F" || tok === "0") {
      bools.push(false);
    } else if (tok === "B") {
      bools.push(true);
    } else if (tok === "S") {
      bools.push(usesSesuaiScheme ? true : false);
    } else {
      return null;
    }
  }

  if (bools.length === 0) return null;
  if (expectedCount !== undefined && bools.length !== expectedCount) {
    return null;
  }
  return bools;
}

/**
 * Parses option letters, 1-based numbers, or option texts into 0-based indices
 * relative to the provided `options` array.
 *
 * `originalLetters` maps each compacted option position to its original column letter
 * (e.g. ["A", "B", "D"] if column C was empty in Excel).
 */
export function parseOptionIndicesFromRaw(
  raw: string,
  options: string[],
  originalLetters?: string[]
): number[] {
  const trimmed = raw.trim();
  if (!trimmed || options.length === 0) return [];

  const letterLookup = new Map<string, number>();
  if (originalLetters && originalLetters.length === options.length) {
    originalLetters.forEach((letter, idx) => {
      letterLookup.set(letter.toUpperCase(), idx);
    });
  } else {
    options.forEach((_, idx) => {
      const letter = OPTION_LETTERS[idx];
      if (letter) letterLookup.set(letter, idx);
    });
  }

  const stripped = trimmed
    .replace(/^(?:kunci\s*jawaban|kunci|jawaban|opsi|pilihan)\s*[:=-]?\s*/i, "")
    .trim();
  if (!stripped) return [];

  // 1. Check exact text match against one of the options first (handles Kunci = "Jakarta")
  const normStripped = normalizeComparableText(stripped);
  if (normStripped.length >= 2) {
    const exactMatches = options
      .map((opt, idx) => ({ idx, norm: normalizeComparableText(opt) }))
      .filter((entry) => entry.norm === normStripped);
    if (exactMatches.length === 1) {
      return [exactMatches[0].idx];
    }
  }

  const upper = stripped.toUpperCase();

  // 2. Check compact multi-letter form like "AC" or "ABD" (2..options.length unique letters)
  const compactOnlyLetters = upper.replace(/[^A-Z]/g, "");
  if (
    /^[A-H]{2,8}$/.test(upper.trim()) &&
    compactOnlyLetters.length <= options.length
  ) {
    const chars = compactOnlyLetters.split("");
    if (chars.every((ch) => letterLookup.has(ch))) {
      const indices = Array.from(
        new Set(chars.map((ch) => letterLookup.get(ch)!))
      ).sort((a, b) => a - b);
      if (indices.length === chars.length) {
        return indices;
      }
    }
  }

  // 3. Tokenize by delimiters (comma, semicolon, slash, pipe, ampersand, whitespace, "dan")
  const tokens = upper
    .replace(/\b(?:PERNYATAAN|OPSI|PILIHAN|NOMOR|NO\.?|JAWABAN)\b/g, " ")
    .replace(/\b(?:DAN|SERTA|&)\b/g, ",")
    .split(/[,;/|\s]+/)
    .map((t) => t.replace(/^[([{"']+|[)\]}."':]+$/g, "").trim())
    .filter(Boolean);

  const parsed: number[] = [];
  let unrecognized = 0;

  for (const tok of tokens) {
    if (letterLookup.has(tok)) {
      parsed.push(letterLookup.get(tok)!);
      continue;
    }

    const prefixedLetter = tok.match(/^(?:OPSI|JAWABAN|PILIHAN)?([A-H])$/);
    if (prefixedLetter && letterLookup.has(prefixedLetter[1])) {
      parsed.push(letterLookup.get(prefixedLetter[1])!);
      continue;
    }

    if (tok in INDONESIAN_ORDINAL_TO_INDEX) {
      const ordIdx = INDONESIAN_ORDINAL_TO_INDEX[tok];
      if (ordIdx >= 0 && ordIdx < options.length) {
        parsed.push(ordIdx);
        continue;
      }
    }

    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) {
        parsed.push(n - 1);
        continue;
      }
    }

    unrecognized++;
  }

  // Only trust token parse if every token was recognized (or at least one valid match with no junk)
  if (parsed.length > 0 && unrecognized === 0) {
    return Array.from(new Set(parsed)).sort((a, b) => a - b);
  }

  // Fallback for single-choice strings like "B. (2)" or "C. R (usus halus)"
  const leadingLetter = upper.match(/^([A-H])\s*[.):-]\s+/);
  if (leadingLetter && letterLookup.has(leadingLetter[1])) {
    return [letterLookup.get(leadingLetter[1])!];
  }

  // Fallback: check if stripped text contains exact matches for multiple options separated by semicolon/newline
  const subParts = stripped
    .split(/[;\n]+/)
    .map((s) => normalizeComparableText(s))
    .filter((s) => s.length >= 3);
  if (subParts.length > 0) {
    const textIndices: number[] = [];
    for (const part of subParts) {
      const idx = options.findIndex(
        (opt) => normalizeComparableText(opt) === part
      );
      if (idx >= 0) textIndices.push(idx);
    }
    if (textIndices.length === subParts.length) {
      return Array.from(new Set(textIndices)).sort((a, b) => a - b);
    }
  }

  // Last resort: if we had valid tokens alongside minor filler words (e.g. "hanya B")
  if (parsed.length > 0) {
    return Array.from(new Set(parsed)).sort((a, b) => a - b);
  }

  return [];
}

export function parseAnswerLettersArray(
  letters: unknown,
  optionCount: number
): number[] {
  if (!Array.isArray(letters)) return [];
  const indices: number[] = [];
  for (const item of letters) {
    const clean = String(item ?? "")
      .trim()
      .toUpperCase()
      .replace(/^[([{"']+|[)\]}."':]+$/g, "");
    if (clean in LETTER_TO_INDEX) {
      const idx = LETTER_TO_INDEX[clean];
      if (idx >= 0 && idx < optionCount) indices.push(idx);
    } else if (/^\d+$/.test(clean)) {
      const n = Number(clean);
      if (Number.isInteger(n) && n >= 1 && n <= optionCount) {
        indices.push(n - 1);
      }
    }
  }
  return Array.from(new Set(indices)).sort((a, b) => a - b);
}

/**
 * Extracts a True/False sequence explicitly stated in the final conclusion of an explanation,
 * e.g. "**Kesimpulan:** ... adalah Benar, Salah, dan Benar."
 */
function extractTrueFalseFromExplanationConclusion(
  explanation: string,
  expectedCount: number
): boolean[] | null {
  if (!explanation || expectedCount < 1) return null;
  const match = explanation.match(
    /(?:kesimpulan|jadi|urutan(?:nya)?)\s*[:*]*\s*([^\n]+)$/im
  );
  const tail = match ? match[1] : explanation.slice(-240);

  const tokens = tail.match(/\b(?:tidak\s+sesuai|tidak\s+benar|tidak\s+tepat|benar|salah|sesuai|tepat)\b/gi);
  if (!tokens || tokens.length !== expectedCount) return null;

  return tokens.map((tok) => {
    const low = tok.toLowerCase();
    return low === "benar" || low === "sesuai" || low === "tepat";
  });
}

/**
 * Extracts a single answer letter explicitly stated in the final conclusion of an explanation,
 * e.g. "**Kesimpulan:** ... adalah B." or "Jawaban yang tepat adalah opsi C"
 */
function extractSingleLetterFromExplanationConclusion(
  explanation: string,
  optionCount: number
): number | null {
  if (!explanation || optionCount < 2) return null;
  const match = explanation.match(
    /(?:kesimpulan|jawaban\s*(?:akhir|yang\s*tepat|yang\s*benar))\s*[:*]*\s*([^\n]+)$/im
  );
  const tail = match ? match[1] : explanation.slice(-220);

  const explicit = tail.match(
    /\b(?:opsi|pilihan|kunci(?:\s+jawaban)?|jawaban(?:\s+(?:akhir|yang\s+tepat|yang\s+benar))?\s*(?:adalah|yaitu|:)?)\s+\*?\*?([A-H])\*?\*?(?:\b|[.)])/i
  );
  if (explicit) {
    const idx = LETTER_TO_INDEX[explicit[1].toUpperCase()];
    if (idx !== undefined && idx < optionCount) return idx;
  }

  return null;
}

export interface ReconcileInput {
  questionType: QuestionType;
  options: string[];
  answerIndex?: number;
  answerIndices?: number[];
  trueFalseAnswers?: boolean[];
  answerLetters?: unknown;
  hasDocumentKey?: boolean;
  documentKeyRaw?: string;
  explanation?: string;
  officialKey?: StructuredAnswerKeyEntry | null;
}

export interface ReconciledAnswer {
  questionType: QuestionType;
  answerIndex: number;
  answerIndices: number[];
  trueFalseAnswers: boolean[];
  enforcedFromOfficialKey: boolean;
  changedByOfficialKey: boolean;
}

export function applyOfficialKeyEntry(
  qType: QuestionType,
  options: string[],
  entry: StructuredAnswerKeyEntry
): {
  questionType: QuestionType;
  answerIndex: number;
  answerIndices: number[];
  trueFalseAnswers: boolean[];
} | null {
  const optLen = options.length;
  if (optLen === 0) return null;

  // 1. TRUE_FALSE check: either question is TRUE_FALSE or entry explicitly has trueFalseAnswers matching options
  const entryTf =
    Array.isArray(entry.trueFalseAnswers) &&
    entry.trueFalseAnswers.length === optLen
      ? entry.trueFalseAnswers.map(Boolean)
      : parseTrueFalseSequence(entry.rawKey, optLen);

  if (qType === "TRUE_FALSE" || entry.questionType === "TRUE_FALSE") {
    if (entryTf && entryTf.length === optLen) {
      return {
        questionType: "TRUE_FALSE",
        answerIndex: 0,
        answerIndices: [],
        trueFalseAnswers: entryTf,
      };
    }
    return null;
  }

  // If question was misclassified as SINGLE/MULTIPLE_CHOICE but official key clearly has N booleans matching N options
  if (
    entryTf &&
    entryTf.length === optLen &&
    optLen >= 2 &&
    /\b(?:BENAR|SALAH|SESUAI|YA|TIDAK)\b/i.test(entry.rawKey)
  ) {
    return {
      questionType: "TRUE_FALSE",
      answerIndex: 0,
      answerIndices: [],
      trueFalseAnswers: entryTf,
    };
  }

  // 2. Letter / index extraction for SINGLE_CHOICE or MULTIPLE_CHOICE
  let indices = parseAnswerLettersArray(entry.answerLetters, optLen);
  if (indices.length === 0 && entry.rawKey) {
    indices = parseOptionIndicesFromRaw(entry.rawKey, options);
  }
  if (indices.length === 0) return null;

  if (qType === "MULTIPLE_CHOICE" || entry.questionType === "MULTIPLE_CHOICE") {
    return {
      questionType: "MULTIPLE_CHOICE",
      answerIndex: indices[0],
      answerIndices: indices,
      trueFalseAnswers: [],
    };
  }

  // If marked SINGLE_CHOICE in question, yet official key explicitly gives 2+ options -> keep as MULTIPLE_CHOICE
  if (indices.length > 1) {
    return {
      questionType: "MULTIPLE_CHOICE",
      answerIndex: indices[0],
      answerIndices: indices,
      trueFalseAnswers: [],
    };
  }

  return {
    questionType: "SINGLE_CHOICE",
    answerIndex: indices[0],
    answerIndices: [],
    trueFalseAnswers: [],
  };
}

export function reconcileQuestionAnswer(input: ReconcileInput): ReconciledAnswer {
  const optLen = input.options.length;
  const rawIdx =
    typeof input.answerIndex === "number" && Number.isFinite(input.answerIndex)
      ? Math.round(input.answerIndex)
      : 0;
  const clampedIdx = Math.max(0, Math.min(Math.max(0, optLen - 1), rawIdx));

  // Baseline normalized values from raw AI fields
  let baseAnswerIndex = clampedIdx;
  let baseAnswerIndices: number[] = [];
  let baseTrueFalse: boolean[] = [];

  if (input.questionType === "MULTIPLE_CHOICE") {
    const cleaned = Array.isArray(input.answerIndices)
      ? Array.from(
          new Set(
            input.answerIndices
              .map((n) => Math.round(Number(n)))
              .filter((n) => Number.isInteger(n) && n >= 0 && n < optLen)
          )
        ).sort((a, b) => a - b)
      : [];
    baseAnswerIndices = cleaned.length > 0 ? cleaned : [clampedIdx];
    baseAnswerIndex = baseAnswerIndices[0];
  } else if (input.questionType === "TRUE_FALSE") {
    const rawTf = Array.isArray(input.trueFalseAnswers)
      ? input.trueFalseAnswers
      : [];
    baseTrueFalse = Array.from({ length: optLen }, (_, i) => Boolean(rawTf[i]));
    baseAnswerIndex = 0;
  }

  // Step 1: Highest priority — Official Key Entry (from separate Kunci file or embedded key table)
  if (input.officialKey) {
    const applied = applyOfficialKeyEntry(
      input.questionType,
      input.options,
      input.officialKey
    );
    if (applied) {
      const changed =
        applied.questionType !== input.questionType ||
        applied.answerIndex !== baseAnswerIndex ||
        JSON.stringify(applied.answerIndices) !==
          JSON.stringify(baseAnswerIndices) ||
        JSON.stringify(applied.trueFalseAnswers) !==
          JSON.stringify(baseTrueFalse);

      return {
        ...applied,
        enforcedFromOfficialKey: true,
        changedByOfficialKey: changed,
      };
    }
  }

  // Step 2: Inline/visual key detected directly on the question sheet
  const docKeyRaw = String(input.documentKeyRaw ?? "").trim();
  if (input.hasDocumentKey && docKeyRaw) {
    const docApplied = applyOfficialKeyEntry(input.questionType, input.options, {
      sourceNumber: "",
      questionType: input.questionType,
      rawKey: docKeyRaw,
    });
    if (docApplied) {
      return {
        ...docApplied,
        enforcedFromOfficialKey: true,
        changedByOfficialKey: false,
      };
    }
  }

  // Step 3: Reconcile AI `answerLetters` vs `answerIndex`/`answerIndices` and `explanation`
  const letterIndices = parseAnswerLettersArray(input.answerLetters, optLen);
  const explanation = String(input.explanation ?? "");

  if (input.questionType === "SINGLE_CHOICE") {
    let finalIdx = baseAnswerIndex;
    if (letterIndices.length === 1 && letterIndices[0] !== finalIdx) {
      const explIdx = extractSingleLetterFromExplanationConclusion(
        explanation,
        optLen
      );
      if (explIdx === letterIndices[0] || finalIdx === letterIndices[0] + 1) {
        // Classic 1-based off-by-one or explanation agrees with letter
        finalIdx = letterIndices[0];
      } else if (explIdx === null) {
        // Prefer human-readable letter over raw 0-based integer
        finalIdx = letterIndices[0];
      }
    } else if (letterIndices.length === 0) {
      const explIdx = extractSingleLetterFromExplanationConclusion(
        explanation,
        optLen
      );
      if (explIdx !== null && explIdx !== finalIdx && finalIdx === explIdx + 1) {
        finalIdx = explIdx;
      }
    }

    return {
      questionType: "SINGLE_CHOICE",
      answerIndex: finalIdx,
      answerIndices: [],
      trueFalseAnswers: [],
      enforcedFromOfficialKey: false,
      changedByOfficialKey: false,
    };
  }

  if (input.questionType === "MULTIPLE_CHOICE") {
    let finalIndices = baseAnswerIndices;
    if (
      letterIndices.length > 0 &&
      JSON.stringify(letterIndices) !== JSON.stringify(finalIndices)
    ) {
      // Check if raw answerIndices looks 1-based shifted (+1) compared to letterIndices
      const isShiftedByOne =
        letterIndices.length === finalIndices.length &&
        letterIndices.every((v, i) => finalIndices[i] === v + 1);
      if (isShiftedByOne || finalIndices.length <= 1) {
        finalIndices = letterIndices;
      }
    }

    return {
      questionType: "MULTIPLE_CHOICE",
      answerIndex: finalIndices[0] ?? 0,
      answerIndices: finalIndices,
      trueFalseAnswers: [],
      enforcedFromOfficialKey: false,
      changedByOfficialKey: false,
    };
  }

  // TRUE_FALSE self-consistency check against explicit conclusion in explanation
  let finalTf = baseTrueFalse;
  const explTf = extractTrueFalseFromExplanationConclusion(explanation, optLen);
  if (explTf && explTf.length === optLen) {
    finalTf = explTf;
  }

  return {
    questionType: "TRUE_FALSE",
    answerIndex: 0,
    answerIndices: [],
    trueFalseAnswers: finalTf,
    enforcedFromOfficialKey: false,
    changedByOfficialKey: false,
  };
}

export function formatStructuredKeysForPrompt(
  entries: StructuredAnswerKeyEntry[]
): string {
  if (entries.length === 0) return "";
  return entries
    .map((e) => {
      const parts: string[] = [`No. ${e.sourceNumber}:`];
      if (e.trueFalseAnswers && e.trueFalseAnswers.length > 0) {
        parts.push(
          e.trueFalseAnswers.map((b) => (b ? "Benar" : "Salah")).join(", ")
        );
      } else if (e.answerLetters && e.answerLetters.length > 0) {
        parts.push(e.answerLetters.join(", "));
      } else {
        parts.push(e.rawKey);
      }
      if (e.note) {
        parts.push(`— ${e.note}`);
      }
      return parts.join(" ");
    })
    .join("\n");
}

export function serializeAnswerKeyEnvelope(
  entries: StructuredAnswerKeyEntry[],
  sourceSummary: string,
  fallbackRawText = ""
): string {
  const deduped = mergeStructuredKeyEntries([], entries);
  const rawText = formatStructuredKeysForPrompt(deduped) || fallbackRawText;
  const envelope: AnswerKeyEnvelope = {
    version: 1,
    entries: deduped,
    rawText,
    sourceSummary,
  };
  return JSON.stringify(envelope);
}

export function deserializeAnswerKeyEnvelope(
  stored: string | null | undefined
): AnswerKeyEnvelope {
  if (!stored || !stored.trim()) {
    return { version: 1, entries: [], rawText: "", sourceSummary: "" };
  }

  try {
    const parsed = JSON.parse(stored) as Partial<AnswerKeyEnvelope>;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
      return {
        version: 1,
        entries: parsed.entries,
        rawText:
          typeof parsed.rawText === "string"
            ? parsed.rawText
            : formatStructuredKeysForPrompt(parsed.entries),
        sourceSummary:
          typeof parsed.sourceSummary === "string" ? parsed.sourceSummary : "",
      };
    }
  } catch {
    // Backward compatibility: older jobs stored plain text in answerKeyText
  }

  const parsedEntries = parsePlainTextAnswerKeys(stored);
  return {
    version: 1,
    entries: parsedEntries,
    rawText: stored.trim(),
    sourceSummary: "Teks kunci jawaban",
  };
}

/**
 * Fallback parser for plain text key lists like:
 * "No. 1: B\nNo. 2: A, C\nNo. 3: B, S, B"
 */
export function parsePlainTextAnswerKeys(
  rawText: string
): StructuredAnswerKeyEntry[] {
  const entries: StructuredAnswerKeyEntry[] = [];
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");

  for (const line of lines) {
    const m = line
      .trim()
      .match(/^(?:no\.?|nomor|soal)?\s*(\d+[a-z]?)\s*[.):\-=]\s*(.+)$/i);
    if (!m) continue;
    const sourceNumber = normalizeSourceNumber(m[1]);
    if (!sourceNumber) continue;

    // Strip trailing explanation after em-dash / double hyphen
    const body = m[2].trim();
    const [rawPart, ...noteParts] = body.split(/\s+[—–-]{1,2}\s+/);
    const rawKey = (rawPart ?? body).trim();
    const note = noteParts.join(" — ").trim();
    if (!rawKey) continue;

    const tf = parseTrueFalseSequence(rawKey);
    entries.push({
      sourceNumber,
      questionType: tf && tf.length >= 2 ? "TRUE_FALSE" : "UNKNOWN",
      rawKey,
      trueFalseAnswers: tf && tf.length >= 2 ? tf : undefined,
      note: note || undefined,
    });
  }

  return mergeStructuredKeyEntries([], entries);
}

export function mergeStructuredKeyEntries(
  base: StructuredAnswerKeyEntry[],
  incoming: StructuredAnswerKeyEntry[]
): StructuredAnswerKeyEntry[] {
  const map = new Map<string, StructuredAnswerKeyEntry>();

  const upsert = (e: StructuredAnswerKeyEntry) => {
    const num = normalizeSourceNumber(e.sourceNumber);
    if (!num) return;
    const cleanRaw = String(e.rawKey ?? "").trim();
    const cleanLetters = Array.isArray(e.answerLetters)
      ? e.answerLetters
          .map((l) => String(l ?? "").trim().toUpperCase())
          .filter((l) => l in LETTER_TO_INDEX)
      : undefined;
    const cleanTf = Array.isArray(e.trueFalseAnswers)
      ? e.trueFalseAnswers.map(Boolean)
      : undefined;

    if (
      !cleanRaw &&
      (!cleanLetters || cleanLetters.length === 0) &&
      (!cleanTf || cleanTf.length === 0)
    ) {
      return;
    }

    const existing = map.get(num);
    const candidate: StructuredAnswerKeyEntry = {
      sourceNumber: num,
      questionType: e.questionType ?? "UNKNOWN",
      rawKey:
        cleanRaw ||
        (cleanTf && cleanTf.length > 0
          ? cleanTf.map((b) => (b ? "B" : "S")).join(",")
          : (cleanLetters ?? []).join(",")),
      answerLetters:
        cleanLetters && cleanLetters.length > 0 ? cleanLetters : undefined,
      trueFalseAnswers: cleanTf && cleanTf.length > 0 ? cleanTf : undefined,
      note: e.note ? String(e.note).trim() : undefined,
    };

    if (!existing) {
      map.set(num, candidate);
    } else {
      // Keep the richer entry (prefer explicit structured letters/TF or longer note)
      const existingScore =
        (existing.answerLetters?.length ?? 0) * 2 +
        (existing.trueFalseAnswers?.length ?? 0) * 2 +
        (existing.note?.length ?? 0) * 0.05;
      const candScore =
        (candidate.answerLetters?.length ?? 0) * 2 +
        (candidate.trueFalseAnswers?.length ?? 0) * 2 +
        (candidate.note?.length ?? 0) * 0.05;
      if (candScore > existingScore) {
        map.set(num, candidate);
      }
    }
  };

  base.forEach(upsert);
  incoming.forEach(upsert);

  return Array.from(map.values()).sort((a, b) =>
    a.sourceNumber.localeCompare(b.sourceNumber, undefined, { numeric: true })
  );
}

export function buildOfficialKeyLookup(
  entries: StructuredAnswerKeyEntry[]
): Map<string, StructuredAnswerKeyEntry> {
  const map = new Map<string, StructuredAnswerKeyEntry>();
  for (const entry of entries) {
    const num = normalizeSourceNumber(entry.sourceNumber);
    if (num && !map.has(num)) {
      map.set(num, entry);
    }
  }
  return map;
}

export function formatDisplayAnswerKey(q: {
  questionType: QuestionType;
  answerIndex: number;
  answerIndices: number[];
  trueFalseAnswers: boolean[];
}): string {
  if (q.questionType === "MULTIPLE_CHOICE") {
    return (q.answerIndices ?? [])
      .map((idx) => OPTION_LETTERS[idx] ?? String(idx + 1))
      .join(", ");
  }
  if (q.questionType === "TRUE_FALSE") {
    return (q.trueFalseAnswers ?? []).map((b) => (b ? "B" : "S")).join(", ");
  }
  return OPTION_LETTERS[q.answerIndex] ?? "A";
}
