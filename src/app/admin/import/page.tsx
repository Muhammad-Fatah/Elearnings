import { redirect } from "next/navigation";
import { buildLoginRedirectUrl, getAdminSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ReferenceExamOption } from "@/components/admin/AiQuestionGeneratorPanel";
import ImportClient from "./ImportClient";

type PageProps = {
  searchParams: Promise<{ job?: string; mode?: string }>;
};

export default async function AdminImportPage({ searchParams }: PageProps) {
  const resolved = await searchParams;
  const initialJobId =
    typeof resolved.job === "string" && resolved.job.trim()
      ? resolved.job.trim()
      : "";
  const initialMode =
    resolved.mode === "ai" || resolved.mode === "json" ? resolved.mode : "auto";

  const session = await getAdminSession();
  if (!session) {
    const nextPath = initialJobId
      ? `/admin/import?job=${encodeURIComponent(initialJobId)}`
      : "/admin/import";
    redirect(buildLoginRedirectUrl(nextPath));
  }

  const existingExams = await prisma.exam.findMany({
    where: { authorId: session.userId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      code: true,
      title: true,
      subject: true,
      level: true,
      durationMinutes: true,
      passingGrade: true,
      mode: true,
      questions: {
        select: {
          questionType: true,
          topic: true,
          optionsJson: true,
        },
      },
    },
  });

  const referenceExams: ReferenceExamOption[] = existingExams
    .filter((e) => e.questions.length > 0)
    .map((e) => {
      const typeCounts = {
        SINGLE_CHOICE: 0,
        MULTIPLE_CHOICE: 0,
        TRUE_FALSE: 0,
      };
      const topicSet = new Set<string>();
      let singleChoiceOptionsSum = 0;
      let singleChoiceCount = 0;

      for (const q of e.questions) {
        if (q.questionType === "MULTIPLE_CHOICE") {
          typeCounts.MULTIPLE_CHOICE += 1;
        } else if (q.questionType === "TRUE_FALSE") {
          typeCounts.TRUE_FALSE += 1;
        } else {
          typeCounts.SINGLE_CHOICE += 1;
          try {
            const opts = JSON.parse(q.optionsJson);
            if (Array.isArray(opts) && opts.length >= 2) {
              singleChoiceOptionsSum += opts.length;
              singleChoiceCount += 1;
            }
          } catch {
            // abaikan
          }
        }
        if (q.topic && q.topic.trim() && q.topic.trim() !== "Umum") {
          topicSet.add(q.topic.trim());
        }
      }

      const avgOpts =
        singleChoiceCount > 0 ? singleChoiceOptionsSum / singleChoiceCount : 5;

      return {
        id: e.id,
        code: e.code,
        title: e.title,
        subject: e.subject,
        level: e.level,
        durationMinutes: e.durationMinutes,
        passingGrade: e.passingGrade,
        mode: e.mode === "EXAM" ? "EXAM" : "PRACTICE",
        questionCount: e.questions.length,
        topics: Array.from(topicSet).slice(0, 15),
        typeCounts,
        defaultOptionCount: avgOpts <= 4.3 ? 4 : 5,
      };
    });

  return (
    <ImportClient
      initialJobId={initialJobId}
      initialMode={initialMode}
      referenceExams={referenceExams}
    />
  );
}
