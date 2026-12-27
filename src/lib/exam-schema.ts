import { z } from "zod";

export const questionTypeSchema = z.enum([
  "SINGLE_CHOICE",
  "MULTIPLE_CHOICE",
  "TRUE_FALSE",
]);

export type QuestionType = z.infer<typeof questionTypeSchema>;

export const questionInputSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    questionType: questionTypeSchema.default("SINGLE_CHOICE"),
    topic: z.string().trim().min(1).default("Umum"),
    text: z.string().trim().min(1, "Teks pertanyaan tidak boleh kosong"),
    options: z
      .array(
        z.string().trim().min(1, "Teks pilihan/pernyataan tidak boleh kosong")
      )
      .min(1, "Minimal harus ada 1 pilihan/pernyataan")
      .max(8, "Maksimal 8 pilihan/pernyataan"),
    answerIndex: z.number().int().min(0).default(0),
    answerIndices: z.array(z.number().int().min(0)).default([]),
    trueFalseAnswers: z.array(z.boolean()).default([]),
    explanation: z.string().optional().default(""),
    needsImage: z.boolean().optional().default(false),
    imageHint: z.string().optional().default(""),
    imageUrl: z.string().optional().nullable(),
    imageUrls: z.array(z.string().trim().min(1)).default([]),
  })
  .superRefine((q, ctx) => {
    if (q.questionType === "SINGLE_CHOICE") {
      if (q.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "PG Tunggal minimal memiliki 2 pilihan jawaban",
          path: ["options"],
        });
      }
      if (q.answerIndex < 0 || q.answerIndex >= q.options.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "answerIndex melebihi jumlah pilihan jawaban",
          path: ["answerIndex"],
        });
      }
    } else if (q.questionType === "MULTIPLE_CHOICE") {
      if (q.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "PG Kompleks minimal memiliki 2 pilihan pernyataan",
          path: ["options"],
        });
      }
      const valid = q.answerIndices.filter(
        (i) => i >= 0 && i < q.options.length
      );
      if (valid.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "PG Kompleks wajib memiliki minimal 1 kunci jawaban benar",
          path: ["answerIndices"],
        });
      }
    } else if (q.questionType === "TRUE_FALSE") {
      if (q.trueFalseAnswers.length !== q.options.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Jumlah kunci Benar/Salah harus sama dengan jumlah pernyataan",
          path: ["trueFalseAnswers"],
        });
      }
    }
  });

export type QuestionInput = z.infer<typeof questionInputSchema>;

export const examImportSchema = z.object({
  meta: z.object({
    title: z.string().trim().min(1, "Judul ujian wajib diisi"),
    subject: z.string().trim().min(1).default("Umum"),
    level: z.string().trim().min(1).default("Umum"),
    durationMinutes: z.number().int().min(1).max(300).default(60),
    passingGrade: z.number().int().min(0).max(100).default(75),
    allowShuffle: z.boolean().default(true),
    showDiscussion: z.boolean().default(true),
    mode: z.enum(["PRACTICE", "EXAM"]).optional().default("PRACTICE"),
  }),
  questions: z
    .array(questionInputSchema)
    .min(1, "Minimal harus ada 1 soal dalam paket ujian"),
});

export type ExamImportPayload = z.infer<typeof examImportSchema>;
