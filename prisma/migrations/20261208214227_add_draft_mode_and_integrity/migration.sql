-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Attempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "participantNo" TEXT NOT NULL,
    "answersJson" TEXT NOT NULL DEFAULT '{}',
    "score" INTEGER,
    "correctCount" INTEGER,
    "tabSwitchCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" DATETIME,
    CONSTRAINT "Attempt_examId_fkey" FOREIGN KEY ("examId") REFERENCES "Exam" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Attempt" ("answersJson", "correctCount", "examId", "id", "participantNo", "score", "startedAt", "studentName", "submittedAt") SELECT "answersJson", "correctCount", "examId", "id", "participantNo", "score", "startedAt", "studentName", "submittedAt" FROM "Attempt";
DROP TABLE "Attempt";
ALTER TABLE "new_Attempt" RENAME TO "Attempt";
CREATE TABLE "new_Exam" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 60,
    "passingGrade" INTEGER NOT NULL DEFAULT 75,
    "allowShuffle" BOOLEAN NOT NULL DEFAULT true,
    "showDiscussion" BOOLEAN NOT NULL DEFAULT true,
    "mode" TEXT NOT NULL DEFAULT 'PRACTICE',
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "authorId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Exam_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Exam" ("allowShuffle", "authorId", "code", "createdAt", "durationMinutes", "id", "isActive", "level", "passingGrade", "showDiscussion", "subject", "title") SELECT "allowShuffle", "authorId", "code", "createdAt", "durationMinutes", "id", "isActive", "level", "passingGrade", "showDiscussion", "subject", "title" FROM "Exam";
DROP TABLE "Exam";
ALTER TABLE "new_Exam" RENAME TO "Exam";
CREATE UNIQUE INDEX "Exam_code_key" ON "Exam"("code");
CREATE TABLE "new_Question" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "questionType" TEXT NOT NULL DEFAULT 'SINGLE_CHOICE',
    "topic" TEXT NOT NULL DEFAULT 'Umum',
    "text" TEXT NOT NULL,
    "imageUrl" TEXT,
    "needsImage" BOOLEAN NOT NULL DEFAULT false,
    "imageHint" TEXT,
    "optionsJson" TEXT NOT NULL,
    "answerIndex" INTEGER NOT NULL,
    "explanation" TEXT,
    CONSTRAINT "Question_examId_fkey" FOREIGN KEY ("examId") REFERENCES "Exam" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Question" ("answerIndex", "examId", "explanation", "id", "imageUrl", "optionsJson", "order", "text", "topic") SELECT "answerIndex", "examId", "explanation", "id", "imageUrl", "optionsJson", "order", "text", "topic" FROM "Question";
DROP TABLE "Question";
ALTER TABLE "new_Question" RENAME TO "Question";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
