-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Question" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "questionType" TEXT NOT NULL DEFAULT 'SINGLE_CHOICE',
    "topic" TEXT NOT NULL DEFAULT 'Umum',
    "text" TEXT NOT NULL,
    "imageUrl" TEXT,
    "imagesJson" TEXT,
    "needsImage" BOOLEAN NOT NULL DEFAULT false,
    "imageHint" TEXT,
    "optionsJson" TEXT NOT NULL,
    "answerIndex" INTEGER NOT NULL DEFAULT 0,
    "answerKeyJson" TEXT,
    "explanation" TEXT,
    CONSTRAINT "Question_examId_fkey" FOREIGN KEY ("examId") REFERENCES "Exam" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Question" ("answerIndex", "examId", "explanation", "id", "imageHint", "imageUrl", "needsImage", "optionsJson", "order", "questionType", "text", "topic") SELECT "answerIndex", "examId", "explanation", "id", "imageHint", "imageUrl", "needsImage", "optionsJson", "order", "questionType", "text", "topic" FROM "Question";
DROP TABLE "Question";
ALTER TABLE "new_Question" RENAME TO "Question";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
