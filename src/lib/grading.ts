import type { QuestionInput } from "@/lib/exam-schema";
import { hydrateQuestionFromDb, type DbQuestionRow } from "@/lib/question-utils";

export type StudentAnswer = number | number[] | (boolean | null)[] | null | undefined;
export type AnswerMap = Record<string, StudentAnswer>;

export interface QuestionWithId extends QuestionInput {
  id: string;
  order: number;
}

export interface GradedQuestionResult {
  questionId: string;
  order: number;
  questionType: QuestionInput["questionType"];
  topic: string;
  text: string;
  imageUrls: string[];
  options: string[];
  studentAnswer: StudentAnswer;
  isAnswered: boolean;
  isCorrect: boolean;
  correctAnswerIndex: number;
  correctAnswerIndices: number[];
  correctTrueFalse: boolean[];
  explanation: string;
}

export interface TopicStat {
  topic: string;
  correct: number;
  total: number;
  percentage: number;
}

export interface GradedExamSummary {
  score: number;
  correctCount: number;
  totalQuestions: number;
  results: GradedQuestionResult[];
  topicBreakdown: TopicStat[];
}

export function hydrateQuestionWithId(
  row: DbQuestionRow & { id: string; order: number }
): QuestionWithId {
  return {
    ...hydrateQuestionFromDb(row),
    id: row.id,
    order: row.order,
  };
}

export function evaluateQuestionAnswer(
  q: QuestionInput,
  rawAnswer: StudentAnswer
): { isAnswered: boolean; isCorrect: boolean } {
  if (q.questionType === "SINGLE_CHOICE") {
    const isAnswered =
      typeof rawAnswer === "number" &&
      Number.isInteger(rawAnswer) &&
      rawAnswer >= 0 &&
      rawAnswer < q.options.length;
    return {
      isAnswered,
      isCorrect: isAnswered && rawAnswer === q.answerIndex,
    };
  }

  if (q.questionType === "MULTIPLE_CHOICE") {
    if (!Array.isArray(rawAnswer)) {
      return { isAnswered: false, isCorrect: false };
    }
    const chosen = Array.from(
      new Set(
        rawAnswer
          .map((v) => Number(v))
          .filter(
            (n) => Number.isInteger(n) && n >= 0 && n < q.options.length
          )
      )
    ).sort((a, b) => a - b);

    const expected = Array.from(new Set(q.answerIndices)).sort((a, b) => a - b);
    const isAnswered = chosen.length > 0;
    const isCorrect =
      isAnswered &&
      chosen.length === expected.length &&
      chosen.every((val, idx) => val === expected[idx]);

    return { isAnswered, isCorrect };
  }

  // TRUE_FALSE
  if (!Array.isArray(rawAnswer) || rawAnswer.length !== q.options.length) {
    return { isAnswered: false, isCorrect: false };
  }
  const isAnswered = rawAnswer.every((v) => typeof v === "boolean");
  const isCorrect =
    isAnswered &&
    q.trueFalseAnswers.length === q.options.length &&
    q.trueFalseAnswers.every((expected, idx) => rawAnswer[idx] === expected);

  return { isAnswered, isCorrect };
}

export function gradeExamAttempt(
  questions: QuestionWithId[],
  answers: AnswerMap
): GradedExamSummary {
  const results: GradedQuestionResult[] = [];
  const topicMap = new Map<string, { correct: number; total: number }>();

  let correctCount = 0;

  for (const q of questions) {
    const studentAnswer = answers[q.id] ?? null;
    const { isAnswered, isCorrect } = evaluateQuestionAnswer(q, studentAnswer);

    if (isCorrect) correctCount++;

    const topicName = q.topic || "Umum";
    const entry = topicMap.get(topicName) ?? { correct: 0, total: 0 };
    entry.total += 1;
    if (isCorrect) entry.correct += 1;
    topicMap.set(topicName, entry);

    results.push({
      questionId: q.id,
      order: q.order,
      questionType: q.questionType,
      topic: topicName,
      text: q.text,
      imageUrls: q.imageUrls,
      options: q.options,
      studentAnswer,
      isAnswered,
      isCorrect,
      correctAnswerIndex: q.answerIndex,
      correctAnswerIndices: q.answerIndices,
      correctTrueFalse: q.trueFalseAnswers,
      explanation: q.explanation,
    });
  }

  const totalQuestions = questions.length;
  const score =
    totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;

  const topicBreakdown: TopicStat[] = Array.from(topicMap.entries())
    .map(([topic, stat]) => ({
      topic,
      correct: stat.correct,
      total: stat.total,
      percentage:
        stat.total > 0 ? Math.round((stat.correct / stat.total) * 100) : 0,
    }))
    .sort((a, b) => a.percentage - b.percentage);

  return {
    score,
    correctCount,
    totalQuestions,
    results,
    topicBreakdown,
  };
}
