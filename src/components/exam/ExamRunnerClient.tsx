"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import type { QuestionType } from "@/lib/exam-schema";
import { OPTION_LETTERS } from "@/lib/question-utils";
import QuestionContent from "@/components/QuestionContent";

export interface PublicExamMeta {
  id: string;
  code: string;
  title: string;
  subject: string;
  level: string;
  durationMinutes: number;
  passingGrade: number;
  allowShuffle: boolean;
  showDiscussion: boolean;
  mode: string;
  questionCount: number;
}

interface PublicQuestion {
  id: string;
  order: number;
  questionType: QuestionType;
  topic: string;
  text: string;
  imageUrls: string[];
  options: string[];
}

type AnswerValue = number | number[] | (boolean | null)[] | null;
type AnswerMap = Record<string, AnswerValue>;

interface TopicStat {
  topic: string;
  correct: number;
  total: number;
  percentage: number;
}

interface ReviewItem {
  questionId: string;
  order: number;
  questionType: QuestionType;
  topic: string;
  text: string;
  imageUrls: string[];
  options: string[];
  studentAnswer: AnswerValue;
  isAnswered: boolean;
  isCorrect: boolean;
  correctAnswerIndex: number;
  correctAnswerIndices: number[];
  correctTrueFalse: boolean[];
  explanation: string;
}

interface SubmitResult {
  attemptId: string;
  studentName: string;
  participantNo: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  passingGrade: number;
  passed: boolean;
  tabSwitchCount: number;
  startedAt: string;
  submittedAt: string;
  showDiscussion: boolean;
  topicBreakdown: TopicStat[];
  review: ReviewItem[];
}

interface SavedSession {
  attemptId: string;
  studentName: string;
  participantNo: string;
  questionOrder: string[];
  answers: AnswerMap;
  flagged: Record<string, boolean>;
  currentIdx: number;
  tabSwitchCount: number;
}

function isQuestionAnswered(q: PublicQuestion, ans: AnswerValue | undefined): boolean {
  if (ans === null || ans === undefined) return false;
  if (q.questionType === "SINGLE_CHOICE") {
    return typeof ans === "number" && ans >= 0 && ans < q.options.length;
  }
  if (q.questionType === "MULTIPLE_CHOICE") {
    return Array.isArray(ans) && ans.length > 0;
  }
  return (
    Array.isArray(ans) &&
    ans.length === q.options.length &&
    ans.every((v) => typeof v === "boolean")
  );
}

function formatTimer(totalSec: number): string {
  const s = Math.max(0, totalSec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
}

function shuffleIds(ids: string[]): string[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatDurationBetween(startIso: string, endIso: string): string {
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return "< 1 menit";
  }
  const totalSec = Math.round((endMs - startMs) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs} detik`;
  if (secs === 0) return `${mins} menit`;
  return `${mins} mnt ${secs} dtk`;
}

const STORAGE_CHANGE_EVENT = "cbt-session-storage-change";
const RESULT_STORAGE_EVENT = "cbt-result-storage-change";

function subscribeToSessionStorage(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(STORAGE_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(STORAGE_CHANGE_EVENT, onStoreChange);
  };
}

function subscribeToResultStorage(onStoreChange: () => void) {
  window.addEventListener(RESULT_STORAGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener(RESULT_STORAGE_EVENT, onStoreChange);
  };
}

function getServerStorageSnapshot(): string | null {
  return null;
}

function parseSavedSession(raw: string | null): SavedSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SavedSession;
    if (parsed?.attemptId && parsed?.studentName) {
      return parsed;
    }
  } catch {
    // Abaikan storage rusak
  }
  return null;
}

function parseSavedResult(raw: string | null): SubmitResult | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SubmitResult;
    if (parsed?.attemptId && typeof parsed?.score === "number") {
      return parsed;
    }
  } catch {
    // Abaikan storage rusak
  }
  return null;
}

export default function ExamRunnerClient({ exam }: { exam: PublicExamMeta }) {
  const storageKey = `cbt-session-${exam.code}`;
  const resultStorageKey = `cbt-result-${exam.code}`;

  const getClientStorageSnapshot = useCallback(() => {
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }, [storageKey]);

  const getClientResultSnapshot = useCallback(() => {
    try {
      return window.sessionStorage.getItem(resultStorageKey);
    } catch {
      return null;
    }
  }, [resultStorageKey]);

  const rawSavedSession = useSyncExternalStore(
    subscribeToSessionStorage,
    getClientStorageSnapshot,
    getServerStorageSnapshot
  );

  const rawSavedResult = useSyncExternalStore(
    subscribeToResultStorage,
    getClientResultSnapshot,
    getServerStorageSnapshot
  );

  const savedSession = useMemo(
    () => parseSavedSession(rawSavedSession),
    [rawSavedSession]
  );

  const cachedResult = useMemo(
    () => parseSavedResult(rawSavedResult),
    [rawSavedResult]
  );

  const [phase, setPhase] = useState<"lobby" | "running" | "result">("lobby");
  const [dismissedCachedResult, setDismissedCachedResult] = useState(false);
  const [studentNameDraft, setStudentNameDraft] = useState<string | null>(null);
  const [participantNoDraft, setParticipantNoDraft] = useState<string | null>(
    null
  );
  const studentName = studentNameDraft ?? savedSession?.studentName ?? "";
  const participantNo = participantNoDraft ?? savedSession?.participantNo ?? "";

  const [shuffleEnabled, setShuffleEnabled] = useState(exam.allowShuffle);

  const [starting, setStarting] = useState(false);
  const [lobbyError, setLobbyError] = useState("");

  // State sesi aktif
  const [attemptId, setAttemptId] = useState("");
  const [questions, setQuestions] = useState<PublicQuestion[]>([]);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [fontScale, setFontScale] = useState<"sm" | "md" | "lg">("md");
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [tabWarning, setTabWarning] = useState(false);

  // Timer sinkron server
  const [expiresAtMs, setExpiresAtMs] = useState<number>(0);
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [remainingSec, setRemainingSec] = useState<number>(
    exam.durationMinutes * 60
  );

  // Modal & Result
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);
  const [showConfirmSubmit, setShowConfirmSubmit] = useState(false);
  const [showMobileNav, setShowMobileNav] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [reviewFilter, setReviewFilter] = useState<"all" | "wrong" | "correct">(
    "all"
  );

  const autoSubmittedRef = useRef(false);
  const submittingRef = useRef(false);
  const answersRef = useRef<AnswerMap>(answers);
  const tabSwitchCountRef = useRef<number>(tabSwitchCount);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    tabSwitchCountRef.current = tabSwitchCount;
  }, [tabSwitchCount]);

  // Auto-save sesi ke localStorage saat ujian berlangsung
  useEffect(() => {
    if (phase !== "running" || !attemptId || questions.length === 0) return;
    try {
      const payload: SavedSession = {
        attemptId,
        studentName,
        participantNo,
        questionOrder: questions.map((q) => q.id),
        answers,
        flagged,
        currentIdx,
        tabSwitchCount,
      };
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
      window.dispatchEvent(new Event(STORAGE_CHANGE_EVENT));
    } catch {
      // Abaikan quota storage
    }
  }, [
    phase,
    attemptId,
    studentName,
    participantNo,
    questions,
    answers,
    flagged,
    currentIdx,
    tabSwitchCount,
    storageKey,
  ]);

  // Pencatat pindah tab ringan selama ujian berlangsung
  useEffect(() => {
    if (phase !== "running") return;
    const handleVisibility = () => {
      if (document.hidden) {
        setTabSwitchCount((prev) => prev + 1);
        setTabWarning(true);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibility);
  }, [phase]);

  // Peringatan sebelum menutup tab / refresh saat ujian berlangsung
  useEffect(() => {
    if (phase !== "running") return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [phase]);

  // Shortcut keyboard Panah Kiri/Kanan untuk navigasi soal di desktop
  useEffect(() => {
    if (phase !== "running" || showConfirmSubmit || Boolean(zoomImageUrl)) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        setCurrentIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "ArrowRight") {
        setCurrentIdx((i) => Math.min(questions.length - 1, i + 1));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [phase, showConfirmSubmit, zoomImageUrl, questions.length]);

  const clearSavedSessionStorage = useCallback(() => {
    try {
      window.localStorage.removeItem(storageKey);
      window.dispatchEvent(new Event(STORAGE_CHANGE_EVENT));
    } catch {
      // Abaikan
    }
  }, [storageKey]);

  const clearCachedResultStorage = useCallback(() => {
    try {
      window.sessionStorage.removeItem(resultStorageKey);
      window.dispatchEvent(new Event(RESULT_STORAGE_EVENT));
    } catch {
      // Abaikan
    }
  }, [resultStorageKey]);

  const saveCachedResultStorage = useCallback(
    (payload: SubmitResult) => {
      try {
        window.sessionStorage.setItem(resultStorageKey, JSON.stringify(payload));
        window.dispatchEvent(new Event(RESULT_STORAGE_EVENT));
      } catch {
        // Abaikan quota storage
      }
    },
    [resultStorageKey]
  );

  const submitExam = useCallback(async () => {
    if (!attemptId || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    setShowConfirmSubmit(false);

    try {
      const res = await fetch(`/api/exams/${exam.code}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attemptId,
          answers: answersRef.current,
          tabSwitchCount: tabSwitchCountRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitError(data.error || "Gagal mengirim jawaban ujian.");
        autoSubmittedRef.current = false;
        return;
      }

      const submitData = data as SubmitResult;
      clearSavedSessionStorage();
      saveCachedResultStorage(submitData);
      setDismissedCachedResult(false);
      setResult(submitData);
      setPhase("result");
    } catch {
      setSubmitError("Gagal terhubung ke server. Silakan coba kirim kembali.");
      autoSubmittedRef.current = false;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    attemptId,
    exam.code,
    clearSavedSessionStorage,
    saveCachedResultStorage,
  ]);

  // Tick timer berbasis waktu server + auto-submit saat habis
  useEffect(() => {
    if (phase !== "running" || !expiresAtMs) return;

    const tick = () => {
      const serverNowApprox = Date.now() + clockOffsetMs;
      const diffSec = Math.max(
        0,
        Math.floor((expiresAtMs - serverNowApprox) / 1000)
      );
      setRemainingSec(diffSec);

      if (diffSec === 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        void submitExam();
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [phase, expiresAtMs, clockOffsetMs, submitExam]);

  async function handleStart(resume = false) {
    const nameToUse = resume && savedSession ? savedSession.studentName : studentName.trim();
    const noToUse = resume && savedSession ? savedSession.participantNo : participantNo.trim();

    if (!nameToUse || !noToUse) {
      setLobbyError("Isi Nama Lengkap dan Nomor Peserta / Kelas terlebih dahulu.");
      return;
    }

    setStarting(true);
    setLobbyError("");

    try {
      const res = await fetch(`/api/exams/${exam.code}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentName: nameToUse,
          participantNo: noToUse,
          attemptId: resume && savedSession ? savedSession.attemptId : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.expired) {
          clearSavedSessionStorage();
        }
        setLobbyError(data.error || "Gagal memulai ujian.");
        return;
      }

      const incomingQuestions = (data.questions ?? []) as PublicQuestion[];
      const qMap = new Map(incomingQuestions.map((q) => [q.id, q]));

      let orderedQuestions: PublicQuestion[] = incomingQuestions;
      const isResumedSameAttempt =
        savedSession && savedSession.attemptId === data.attemptId;

      if (isResumedSameAttempt && savedSession.questionOrder?.length) {
        const restored = savedSession.questionOrder
          .map((id) => qMap.get(id))
          .filter((q): q is PublicQuestion => Boolean(q));
        if (restored.length === incomingQuestions.length) {
          orderedQuestions = restored;
        }
        setAnswers(savedSession.answers ?? {});
        setFlagged(savedSession.flagged ?? {});
        setCurrentIdx(
          Math.min(
            orderedQuestions.length - 1,
            Math.max(0, savedSession.currentIdx ?? 0)
          )
        );
        setTabSwitchCount(
          Math.max(savedSession.tabSwitchCount ?? 0, data.tabSwitchCount ?? 0)
        );
      } else {
        const shouldShuffle =
          exam.allowShuffle && (exam.mode === "EXAM" || shuffleEnabled);
        if (shouldShuffle) {
          const shuffled = shuffleIds(incomingQuestions.map((q) => q.id));
          orderedQuestions = shuffled
            .map((id) => qMap.get(id))
            .filter((q): q is PublicQuestion => Boolean(q));
        }
        setAnswers({});
        setFlagged({});
        setCurrentIdx(0);
        setTabSwitchCount(data.tabSwitchCount ?? 0);
      }

      const serverNowMs = new Date(data.serverNow).getTime();
      const targetExpiresMs = new Date(data.expiresAt).getTime();

      clearCachedResultStorage();
      setResult(null);
      setDismissedCachedResult(false);
      setStudentNameDraft(data.studentName);
      setParticipantNoDraft(data.participantNo);
      setAttemptId(data.attemptId);
      setQuestions(orderedQuestions);
      setClockOffsetMs(serverNowMs - Date.now());
      setExpiresAtMs(targetExpiresMs);
      setTabWarning(false);
      autoSubmittedRef.current = false;
      setPhase("running");
    } catch {
      setLobbyError("Gagal terhubung ke server.");
    } finally {
      setStarting(false);
    }
  }

  function setSingleChoice(questionId: string, optionIdx: number | null) {
    setAnswers((prev) => ({ ...prev, [questionId]: optionIdx }));
  }

  function handleLobbySubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void handleStart(false);
  }

  function handleRetakePractice() {
    clearCachedResultStorage();
    setResult(null);
    setDismissedCachedResult(true);
    setReviewFilter("all");
    setPhase("lobby");
  }

  function toggleMultipleChoice(questionId: string, optionIdx: number) {
    setAnswers((prev) => {
      const curr = Array.isArray(prev[questionId])
        ? (prev[questionId] as number[])
        : [];
      const next = curr.includes(optionIdx)
        ? curr.filter((i) => i !== optionIdx)
        : [...curr, optionIdx].sort((a, b) => a - b);
      return { ...prev, [questionId]: next };
    });
  }

  function setTrueFalseAnswer(
    questionId: string,
    rowIdx: number,
    totalRows: number,
    val: boolean
  ) {
    setAnswers((prev) => {
      const existing = Array.isArray(prev[questionId])
        ? ([...(prev[questionId] as (boolean | null)[])] as (boolean | null)[])
        : Array.from({ length: totalRows }, () => null);
      while (existing.length < totalRows) existing.push(null);
      existing[rowIdx] = val;
      return { ...prev, [questionId]: existing };
    });
  }

  function toggleFlag(questionId: string) {
    setFlagged((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  }

  const answeredCount = useMemo(
    () => questions.filter((q) => isQuestionAnswered(q, answers[q.id])).length,
    [questions, answers]
  );

  const flaggedCount = useMemo(
    () => questions.filter((q) => Boolean(flagged[q.id])).length,
    [questions, flagged]
  );

  const fontSizeClass =
    fontScale === "sm"
      ? "text-sm"
      : fontScale === "lg"
        ? "text-lg"
        : "text-base";

  const activeResult =
    result ?? (phase !== "running" && !dismissedCachedResult ? cachedResult : null);

  // ===================== PHASE 3: HASIL & PEMBAHASAN =====================
  if ((phase === "result" || phase === "lobby") && activeResult) {
    const filteredReview = activeResult.review.filter((item) => {
      if (reviewFilter === "wrong") return !item.isCorrect;
      if (reviewFilter === "correct") return item.isCorrect;
      return true;
    });

    const unansweredCount =
      activeResult.review.length > 0
        ? activeResult.review.filter((r) => !r.isAnswered).length
        : 0;
    const wrongCount = Math.max(
      0,
      activeResult.totalQuestions - activeResult.correctCount - unansweredCount
    );
    const durationLabel = formatDurationBetween(
      activeResult.startedAt,
      activeResult.submittedAt
    );

    return (
      <main className="min-h-screen bg-slate-100 pb-16">
        <header className="bg-slate-900 text-white px-6 py-4">
          <div className="max-w-4xl mx-auto flex items-center justify-between flex-wrap gap-3">
            <div>
              <h1 className="font-bold text-lg">Laporan Hasil Ujian</h1>
              <p className="text-xs text-slate-300">
                {exam.title} • {activeResult.studentName} (
                {activeResult.participantNo})
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-lg border border-slate-600 hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                Cetak / Simpan PDF
              </button>
              {exam.mode === "PRACTICE" && (
                <button
                  type="button"
                  onClick={handleRetakePractice}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  Ulangi Sesi Latihan
                </button>
              )}
              <Link
                href="/"
                onClick={clearCachedResultStorage}
                className="rounded-lg bg-white text-slate-900 hover:bg-slate-100 px-3.5 py-2 text-xs font-bold"
              >
                ← Kembali ke Beranda
              </Link>
            </div>
          </div>
        </header>

        <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
          {/* KARTU SKOR & METRIK LENGKAP */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div className="flex items-center gap-5">
                <div
                  className={`h-24 w-24 shrink-0 rounded-2xl flex flex-col items-center justify-center border-2 ${
                    activeResult.passed
                      ? "bg-green-50 border-green-500 text-green-700"
                      : "bg-red-50 border-red-400 text-red-700"
                  }`}
                >
                  <span className="text-3xl font-extrabold">
                    {activeResult.score}
                  </span>
                  <span className="text-[11px] font-semibold">NILAI</span>
                </div>
                <div className="space-y-1">
                  <span
                    className={`inline-block rounded-full px-3 py-0.5 text-xs font-bold ${
                      activeResult.passed
                        ? "bg-green-100 text-green-800"
                        : "bg-red-100 text-red-800"
                    }`}
                  >
                    {activeResult.passed
                      ? `LULUS KKM (${activeResult.passingGrade})`
                      : `BELUM MENCAPAI KKM (${activeResult.passingGrade})`}
                  </span>
                  <p className="text-sm font-semibold text-slate-900">
                    {activeResult.studentName} •{" "}
                    <span className="font-mono text-xs text-slate-600">
                      {activeResult.participantNo}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500">
                    Kode Ruang:{" "}
                    <span className="font-mono font-semibold text-slate-700">
                      {exam.code}
                    </span>{" "}
                    • Selesai{" "}
                    {new Date(activeResult.submittedAt).toLocaleString("id-ID", {
                      timeZone: "Asia/Jakarta",
                    })}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-4 border-t border-slate-100 text-center">
              <div className="rounded-xl bg-green-50 border border-green-200 p-3">
                <p className="text-[11px] text-green-700 font-medium">Benar</p>
                <p className="text-lg font-extrabold text-green-800">
                  {activeResult.correctCount}
                </p>
              </div>
              <div className="rounded-xl bg-red-50 border border-red-200 p-3">
                <p className="text-[11px] text-red-700 font-medium">Salah</p>
                <p className="text-lg font-extrabold text-red-800">
                  {wrongCount}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500 font-medium">
                  Tidak Dijawab
                </p>
                <p className="text-lg font-extrabold text-slate-800">
                  {activeResult.showDiscussion ? unansweredCount : "—"}
                </p>
              </div>
              <div className="rounded-xl bg-blue-50 border border-blue-200 p-3">
                <p className="text-[11px] text-blue-700 font-medium">Durasi</p>
                <p className="text-sm font-bold text-blue-900 mt-1">
                  {durationLabel}
                </p>
              </div>
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 col-span-2 sm:col-span-1">
                <p className="text-[11px] text-amber-800 font-medium">
                  Pindah Tab
                </p>
                <p className="text-lg font-extrabold text-amber-900">
                  {activeResult.tabSwitchCount}x
                </p>
              </div>
            </div>
          </section>

          {/* ANALISIS TOPIK */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
            <h2 className="font-bold text-slate-900 text-sm">
              Analisis Penguasaan per Topik
            </h2>
            <div className="space-y-2.5">
              {activeResult.topicBreakdown.map((t) => (
                <div key={t.topic} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">
                      {t.topic}
                    </span>
                    <span className="font-semibold text-slate-600">
                      {t.correct}/{t.total} ({t.percentage}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        t.percentage >= 75
                          ? "bg-green-600"
                          : t.percentage >= 50
                            ? "bg-amber-500"
                            : "bg-red-500"
                      }`}
                      style={{ width: `${t.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* PEMBAHASAN */}
          {activeResult.showDiscussion ? (
            <section className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h2 className="font-bold text-slate-900">
                  Pembahasan Soal ({filteredReview.length})
                </h2>
                <div className="flex gap-1.5 text-xs no-print">
                  {(
                    [
                      ["all", "Semua"],
                      ["wrong", "Salah Saja"],
                      ["correct", "Benar Saja"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setReviewFilter(key)}
                      className={`rounded-lg px-3 py-1.5 font-semibold border cursor-pointer ${
                        reviewFilter === key
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredReview.map((item) => (
                <article
                  key={item.questionId}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-900 text-white px-2.5 py-0.5 text-xs font-bold">
                        No. {item.order}
                      </span>
                      <span className="text-xs font-medium text-slate-500">
                        {item.topic}
                      </span>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        item.isCorrect
                          ? "bg-green-100 text-green-800"
                          : "bg-red-100 text-red-700"
                      }`}
                    >
                      {item.isCorrect ? "✓ Benar" : "✕ Salah"}
                    </span>
                  </div>

                  {item.imageUrls.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {item.imageUrls.map((url, idx) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={idx}
                          src={url}
                          alt={`Gambar soal ${item.order}`}
                          onClick={() => setZoomImageUrl(url)}
                          className="max-h-60 rounded-lg border border-slate-200 bg-white cursor-zoom-in"
                        />
                      ))}
                    </div>
                  )}

                  <div className="text-sm text-slate-900">
                    <QuestionContent content={item.text} />
                  </div>

                  {/* TAMPILAN JAWABAN VS KUNCI */}
                  {item.questionType === "TRUE_FALSE" ? (
                    <div className="overflow-x-auto rounded-lg border border-slate-300">
                      <table className="min-w-full border-collapse text-xs sm:text-sm">
                        <thead className="bg-slate-100">
                          <tr>
                            <th className="border border-slate-300 px-3 py-2 text-left">
                              Pernyataan
                            </th>
                            <th className="border border-slate-300 px-3 py-2 text-center w-28">
                              Jawaban Anda
                            </th>
                            <th className="border border-slate-300 px-3 py-2 text-center w-24">
                              Kunci
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {item.options.map((stmt, sIdx) => {
                            const stuArr = Array.isArray(item.studentAnswer)
                              ? (item.studentAnswer as (boolean | null)[])
                              : [];
                            const stuVal = stuArr[sIdx];
                            const keyVal = Boolean(item.correctTrueFalse[sIdx]);
                            const rowRight =
                              typeof stuVal === "boolean" && stuVal === keyVal;
                            return (
                              <tr key={sIdx}>
                                <td className="border border-slate-300 px-3 py-2">
                                  <QuestionContent content={stmt} inline />
                                </td>
                                <td
                                  className={`border border-slate-300 px-3 py-2 text-center font-semibold ${
                                    rowRight
                                      ? "bg-green-50 text-green-700"
                                      : "bg-red-50 text-red-700"
                                  }`}
                                >
                                  {stuVal === true
                                    ? "Benar"
                                    : stuVal === false
                                      ? "Salah"
                                      : "—"}
                                </td>
                                <td className="border border-slate-300 px-3 py-2 text-center font-bold text-green-800 bg-green-50/50">
                                  {keyVal ? "Benar" : "Salah"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="space-y-1.5 text-sm">
                      {item.options.map((opt, optIdx) => {
                        const isKey =
                          item.questionType === "MULTIPLE_CHOICE"
                            ? item.correctAnswerIndices.includes(optIdx)
                            : item.correctAnswerIndex === optIdx;
                        const isChosen =
                          item.questionType === "MULTIPLE_CHOICE"
                            ? Array.isArray(item.studentAnswer) &&
                              (item.studentAnswer as number[]).includes(optIdx)
                            : item.studentAnswer === optIdx;

                        let style = "border-slate-200 bg-white text-slate-800";
                        if (isKey) {
                          style =
                            "border-green-500 bg-green-50 text-green-950 font-medium";
                        } else if (isChosen && !isKey) {
                          style = "border-red-400 bg-red-50 text-red-900";
                        }

                        return (
                          <div
                            key={optIdx}
                            className={`rounded-lg border px-3 py-2 flex items-start justify-between gap-2 ${style}`}
                          >
                            <div className="flex items-start gap-2">
                              <span className="font-bold text-xs mt-0.5">
                                {item.questionType === "MULTIPLE_CHOICE"
                                  ? isChosen
                                    ? "☑"
                                    : "☐"
                                  : `${OPTION_LETTERS[optIdx]}.`}
                              </span>
                              <QuestionContent content={opt} inline />
                            </div>
                            <div className="flex gap-1 shrink-0 text-[11px] font-bold">
                              {isChosen && (
                                <span className="rounded bg-slate-800 text-white px-1.5 py-0.5">
                                  Pilihan Anda
                                </span>
                              )}
                              {isKey && (
                                <span className="rounded bg-green-600 text-white px-1.5 py-0.5">
                                  Kunci
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {item.explanation && (
                    <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 space-y-1.5 text-xs sm:text-sm text-blue-950">
                      <p className="font-bold text-blue-900">Pembahasan:</p>
                      <QuestionContent content={item.explanation} />
                    </div>
                  )}
                </article>
              ))}
            </section>
          ) : (
            <div className="rounded-xl bg-slate-200/70 border border-slate-300 p-5 text-center text-sm text-slate-700">
              Kunci jawaban dan pembahasan untuk paket ini sedang dikunci oleh
              pengajar.
            </div>
          )}

          {/* BAR AKSI BAWAH HALAMAN HASIL */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex items-center justify-between flex-wrap gap-3 no-print">
            <div className="flex items-center gap-2 flex-wrap">
              <Link
                href="/"
                onClick={clearCachedResultStorage}
                className="rounded-xl bg-slate-900 hover:bg-slate-800 text-white px-4 py-2.5 text-xs font-bold"
              >
                ← Kembali ke Beranda / Masuk Ruang Lain
              </Link>
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2.5 text-xs font-semibold cursor-pointer"
              >
                Cetak / Simpan PDF
              </button>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {exam.mode === "PRACTICE" && (
                <button
                  type="button"
                  onClick={handleRetakePractice}
                  className="rounded-xl bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 text-xs font-semibold cursor-pointer"
                >
                  Ulangi Sesi Latihan
                </button>
              )}
              <button
                type="button"
                onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 px-3.5 py-2.5 text-xs font-semibold cursor-pointer"
              >
                ↑ Ke Atas
              </button>
            </div>
          </div>
        </div>

        {zoomImageUrl && (
          <div
            onClick={() => setZoomImageUrl(null)}
            className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4 cursor-zoom-out no-print"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomImageUrl}
              alt="Perbesar gambar soal"
              className="max-w-full max-h-[90vh] rounded-lg bg-white p-1 object-contain"
            />
          </div>
        )}
      </main>
    );
  }

  // ===================== PHASE 1: LOBBY IDENTITAS =====================
  if (phase === "lobby") {
    return (
      <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-xl bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="bg-slate-900 text-white px-6 py-5 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Link
                href="/"
                className="text-xs text-slate-300 hover:text-white transition"
              >
                ← Ganti Kode Ruang
              </Link>
              <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold">
                {exam.mode === "EXAM" ? "Mode Ujian (1x Kirim)" : "Mode Latihan"}
              </span>
            </div>
            <div>
              <span className="text-xs font-mono uppercase tracking-wider text-blue-300">
                Kode Ruang: {exam.code}
              </span>
              <h1 className="text-xl font-bold mt-0.5">{exam.title}</h1>
              <p className="text-xs text-slate-300 mt-0.5">
                {exam.subject} • {exam.level}
              </p>
            </div>
          </div>

          <div className="p-6 space-y-5">
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Jumlah Soal</p>
                <p className="text-lg font-bold text-slate-900">
                  {exam.questionCount}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Durasi</p>
                <p className="text-lg font-bold text-slate-900">
                  {exam.durationMinutes} mnt
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">KKM</p>
                <p className="text-lg font-bold text-slate-900">
                  {exam.passingGrade}
                </p>
              </div>
            </div>

            {savedSession && (
              <div className="rounded-xl bg-amber-50 border border-amber-300 p-4 space-y-2.5">
                <p className="text-xs text-amber-950">
                  Ditemukan sesi belum selesai atas nama{" "}
                  <strong>{savedSession.studentName}</strong> (
                  {savedSession.participantNo}). Jawaban Anda masih tersimpan di
                  perangkat ini.
                </p>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => handleStart(true)}
                    className="flex-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white py-2 px-3 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {starting
                      ? "Memulihkan Sesi..."
                      : "Lanjutkan Sesi Sebelumnya →"}
                  </button>
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => {
                      clearSavedSessionStorage();
                      setStudentNameDraft("");
                      setParticipantNoDraft("");
                    }}
                    className="rounded-lg border border-amber-400 bg-white hover:bg-amber-100 text-amber-900 py-2 px-3 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Hapus Sesi
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleLobbySubmit} className="space-y-4">
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nama Lengkap Peserta
                  </label>
                  <input
                    type="text"
                    required
                    value={studentName}
                    onChange={(e) => setStudentNameDraft(e.target.value)}
                    placeholder="Contoh: Budi Santoso"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nomor Peserta / Kelas / NIS
                  </label>
                  <input
                    type="text"
                    required
                    value={participantNo}
                    onChange={(e) => setParticipantNoDraft(e.target.value)}
                    placeholder="Contoh: 6A-14 atau 2026001"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                {exam.allowShuffle &&
                  (exam.mode === "EXAM" ? (
                    <p className="text-xs text-slate-500 pt-1">
                      Urutan soal akan diacak secara otomatis oleh sistem.
                    </p>
                  ) : (
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={shuffleEnabled}
                        onChange={(e) => setShuffleEnabled(e.target.checked)}
                      />
                      Acak urutan soal saat mulai
                    </label>
                  ))}
              </div>

              <div className="rounded-lg bg-blue-50 border border-blue-200 p-3 text-xs text-blue-900 space-y-1">
                <p className="font-semibold">Petunjuk Pengerjaan:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>
                    Waktu berjalan otomatis mengikuti server sejak tombol Mulai
                    Ujian ditekan.
                  </li>
                  <li>
                    Ketuk gambar soal jika ingin memperbesar tampilan pada layar.
                  </li>
                  <li>
                    Tetap berada di tab ini selama ujian—perpindahan tab akan
                    tercatat pada laporan pengajar.
                  </li>
                </ul>
              </div>

              {lobbyError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
                  {lobbyError}
                </div>
              )}

              <button
                type="submit"
                disabled={starting}
                className="w-full rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white py-3 text-sm font-bold cursor-pointer"
              >
                {starting ? "Menyiapkan Soal..." : "Mulai Ujian Sekarang →"}
              </button>
            </form>
          </div>
        </div>
      </main>
    );
  }

  // ===================== PHASE 2: LAYAR PENGERJAAN UJIAN =====================
  const currentQ = questions[currentIdx];
  if (!currentQ) return null;

  const isLowTime = remainingSec <= 300; // <= 5 menit

  return (
    <main className="min-h-screen bg-slate-100 flex flex-col">
      {/* TOP BAR STICKY */}
      <header className="sticky top-0 z-30 bg-slate-900 text-white px-4 py-3 shadow">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h1 className="font-bold text-sm sm:text-base truncate">
              {exam.title}
            </h1>
            <p className="text-[11px] text-slate-300 truncate">
              {studentName} ({participantNo}) • Terjawab {answeredCount}/
              {questions.length}
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {/* Skala Font */}
            <div className="hidden sm:flex items-center rounded-lg border border-slate-700 overflow-hidden text-xs">
              {(
                [
                  ["sm", "A-"],
                  ["md", "A"],
                  ["lg", "A+"],
                ] as const
              ).map(([size, label]) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setFontScale(size)}
                  className={`px-2 py-1 font-semibold cursor-pointer ${
                    fontScale === size
                      ? "bg-blue-600 text-white"
                      : "bg-slate-800 text-slate-300 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Timer */}
            <div
              className={`rounded-lg px-3 py-1.5 font-mono font-bold text-sm ${
                isLowTime
                  ? "bg-red-600 text-white animate-pulse"
                  : "bg-slate-800 text-emerald-300 border border-slate-700"
              }`}
            >
              ⏱ {formatTimer(remainingSec)}
            </div>

            {/* Tombol Daftar Soal (Mobile) */}
            <button
              type="button"
              onClick={() => setShowMobileNav(true)}
              className="lg:hidden rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              No. {currentIdx + 1}/{questions.length}
            </button>
          </div>
        </div>
      </header>

      {/* PERINGATAN PINDAH TAB */}
      {tabWarning && (
        <div className="bg-amber-100 border-b border-amber-300 px-4 py-2 text-xs text-amber-950">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-2">
            <span>
              <strong>Perhatian:</strong> Aktivitas meninggalkan halaman ujian
              tercatat ({tabSwitchCount} kali). Tetap fokus di tab ini hingga
              selesai.
            </span>
            <button
              type="button"
              onClick={() => setTabWarning(false)}
              className="font-bold underline cursor-pointer shrink-0"
            >
              Mengerti
            </button>
          </div>
        </div>
      )}

      {submitError && (
        <div className="bg-red-100 border-b border-red-300 px-4 py-2 text-xs text-red-800 text-center font-medium">
          {submitError}
        </div>
      )}

      {/* KONTEN UTAMA + SIDEBAR NAVIGASI */}
      <div className="max-w-6xl w-full mx-auto flex-1 p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* AREA SOAL */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5 shadow-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="rounded-lg bg-blue-700 text-white px-3 py-1 text-xs font-bold">
                Soal No. {currentIdx + 1}
              </span>
              <span className="rounded-full bg-slate-100 text-slate-700 px-2.5 py-0.5 text-xs font-semibold">
                {currentQ.questionType === "MULTIPLE_CHOICE"
                  ? "Pilihan Ganda Kompleks (>1 Benar)"
                  : currentQ.questionType === "TRUE_FALSE"
                    ? "Benar / Salah"
                    : "Pilihan Ganda"}
              </span>
              <span className="text-xs text-slate-400">{currentQ.topic}</span>
            </div>

            <button
              type="button"
              onClick={() => toggleFlag(currentQ.id)}
              className={`rounded-lg px-3 py-1 text-xs font-semibold border cursor-pointer ${
                flagged[currentQ.id]
                  ? "bg-amber-100 border-amber-400 text-amber-900"
                  : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {flagged[currentQ.id] ? "★ Ragu-ragu" : "☆ Tandai Ragu-ragu"}
            </button>
          </div>

          {/* GAMBAR SOAL + ZOOM LIGHTBOX */}
          {currentQ.imageUrls.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-3">
                {currentQ.imageUrls.map((url, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setZoomImageUrl(url)}
                    className="group relative rounded-xl border border-slate-200 bg-slate-50 p-1.5 hover:border-blue-400 cursor-zoom-in text-left"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt={`Ilustrasi soal ${currentIdx + 1}`}
                      className="max-h-72 rounded-lg bg-white object-contain"
                    />
                    <span className="block text-[11px] text-center text-slate-500 mt-1 group-hover:text-blue-700">
                      Ketuk gambar untuk memperbesar
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* TEKS SOAL */}
          <div className={`text-slate-900 ${fontSizeClass}`}>
            <QuestionContent content={currentQ.text} />
          </div>

          {/* INPUT JAWABAN SESUAI TIPE SOAL */}
          {currentQ.questionType === "TRUE_FALSE" ? (
            <div className="overflow-x-auto rounded-xl border border-slate-300">
              <table className={`min-w-full border-collapse ${fontSizeClass}`}>
                <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                  <tr>
                    <th className="border border-slate-300 px-3 py-2.5 text-left">
                      Pernyataan
                    </th>
                    <th className="border border-slate-300 px-3 py-2.5 text-center w-24">
                      Benar
                    </th>
                    <th className="border border-slate-300 px-3 py-2.5 text-center w-24">
                      Salah
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {currentQ.options.map((stmt, rowIdx) => {
                    const arr = Array.isArray(answers[currentQ.id])
                      ? (answers[currentQ.id] as (boolean | null)[])
                      : [];
                    const selected = arr[rowIdx];

                    return (
                      <tr key={rowIdx} className="odd:bg-white even:bg-slate-50/40">
                        <td className="border border-slate-300 px-3 py-3 text-slate-900">
                          <QuestionContent content={stmt} inline />
                        </td>
                        <td className="border border-slate-300 px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              setTrueFalseAnswer(
                                currentQ.id,
                                rowIdx,
                                currentQ.options.length,
                                true
                              )
                            }
                            className={`w-full rounded-lg py-2 text-xs font-bold border cursor-pointer ${
                              selected === true
                                ? "bg-blue-700 border-blue-700 text-white"
                                : "bg-white border-slate-300 text-slate-600 hover:bg-blue-50"
                            }`}
                          >
                            Benar
                          </button>
                        </td>
                        <td className="border border-slate-300 px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              setTrueFalseAnswer(
                                currentQ.id,
                                rowIdx,
                                currentQ.options.length,
                                false
                              )
                            }
                            className={`w-full rounded-lg py-2 text-xs font-bold border cursor-pointer ${
                              selected === false
                                ? "bg-blue-700 border-blue-700 text-white"
                                : "bg-white border-slate-300 text-slate-600 hover:bg-blue-50"
                            }`}
                          >
                            Salah
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-2.5">
              {currentQ.questionType === "MULTIPLE_CHOICE" && (
                <p className="text-xs font-semibold text-purple-800 bg-purple-50 border border-purple-200 rounded-lg px-3 py-2">
                  Pilih semua pernyataan yang benar (jawaban benar bisa lebih
                  dari satu).
                </p>
              )}

              {currentQ.options.map((opt, optIdx) => {
                const isSelected =
                  currentQ.questionType === "MULTIPLE_CHOICE"
                    ? Array.isArray(answers[currentQ.id]) &&
                      (answers[currentQ.id] as number[]).includes(optIdx)
                    : answers[currentQ.id] === optIdx;

                return (
                  <button
                    key={optIdx}
                    type="button"
                    onClick={() =>
                      currentQ.questionType === "MULTIPLE_CHOICE"
                        ? toggleMultipleChoice(currentQ.id, optIdx)
                        : setSingleChoice(currentQ.id, optIdx)
                    }
                    className={`w-full text-left rounded-xl border-2 px-4 py-3 flex items-start gap-3 transition cursor-pointer ${
                      isSelected
                        ? "border-blue-600 bg-blue-50 text-slate-950"
                        : "border-slate-200 bg-white hover:border-slate-300 text-slate-800"
                    } ${fontSizeClass}`}
                  >
                    <span
                      className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center ${
                        currentQ.questionType === "MULTIPLE_CHOICE"
                          ? "rounded-md"
                          : "rounded-full"
                      } text-xs font-bold border ${
                        isSelected
                          ? "bg-blue-700 border-blue-700 text-white"
                          : "bg-slate-50 border-slate-300 text-slate-700"
                      }`}
                    >
                      {currentQ.questionType === "MULTIPLE_CHOICE"
                        ? isSelected
                          ? "✓"
                          : ""
                        : OPTION_LETTERS[optIdx]}
                    </span>
                    <div className="flex-1 leading-relaxed">
                      <QuestionContent content={opt} inline />
                    </div>
                  </button>
                );
              })}

              {currentQ.questionType === "SINGLE_CHOICE" &&
                typeof answers[currentQ.id] === "number" && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setSingleChoice(currentQ.id, null)}
                      className="text-xs font-medium text-slate-500 hover:text-red-600 hover:underline cursor-pointer"
                    >
                      Kosongkan pilihan jawaban
                    </button>
                  </div>
                )}
            </div>
          )}

          {/* NAVIGASI BAWAH */}
          <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={currentIdx === 0}
              onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
              className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 px-4 py-2.5 text-sm font-semibold text-slate-700 cursor-pointer"
            >
              ← Sebelumnya
            </button>

            {currentIdx < questions.length - 1 ? (
              <button
                type="button"
                onClick={() =>
                  setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))
                }
                className="rounded-xl bg-blue-700 hover:bg-blue-800 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
              >
                Selanjutnya →
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowConfirmSubmit(true)}
                className="rounded-xl bg-green-600 hover:bg-green-700 px-5 py-2.5 text-sm font-bold text-white cursor-pointer"
              >
                Selesaikan &amp; Kirim Jawaban
              </button>
            )}
          </div>
        </section>

        {/* PANEL NAVIGASI NOMOR SOAL (DESKTOP) */}
        <aside className="hidden lg:block lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 space-y-4 sticky top-20">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-sm text-slate-900">Navigasi Soal</h2>
            <span className="text-xs text-slate-500">
              {answeredCount}/{questions.length} dijawab
            </span>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const answered = isQuestionAnswered(q, answers[q.id]);
              const isFlag = Boolean(flagged[q.id]);
              const isCurrent = idx === currentIdx;

              let btnClass =
                "border-slate-300 bg-white text-slate-700 hover:bg-slate-50";
              if (isCurrent) {
                btnClass = "border-blue-700 bg-blue-700 text-white font-bold";
              } else if (isFlag) {
                btnClass =
                  "border-amber-400 bg-amber-100 text-amber-900 font-bold";
              } else if (answered) {
                btnClass =
                  "border-green-500 bg-green-100 text-green-800 font-bold";
              }

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setCurrentIdx(idx)}
                  className={`h-10 rounded-lg border text-xs cursor-pointer transition ${btnClass}`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 pt-2 border-t border-slate-100">
            <span className="flex items-center gap-1">
              <span className="h-3 w-3 rounded bg-green-100 border border-green-500 inline-block" />
              Dijawab
            </span>
            <span className="flex items-center gap-1">
              <span className="h-3 w-3 rounded bg-amber-100 border border-amber-400 inline-block" />
              Ragu-ragu
            </span>
            <span className="flex items-center gap-1">
              <span className="h-3 w-3 rounded bg-white border border-slate-300 inline-block" />
              Belum
            </span>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => setShowConfirmSubmit(true)}
            className="w-full rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white py-2.5 text-sm font-bold cursor-pointer"
          >
            {submitting ? "Mengirim..." : "Selesaikan & Kirim Jawaban"}
          </button>
        </aside>
      </div>

      {/* DRAWER NAVIGASI MOBILE */}
      {showMobileNav && (
        <div
          onClick={() => setShowMobileNav(false)}
          className="fixed inset-0 z-40 bg-black/60 flex items-end lg:hidden"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-white rounded-t-2xl p-5 space-y-4 max-h-[80vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-sm">
                Pilih Nomor Soal ({answeredCount}/{questions.length} dijawab)
              </h3>
              <button
                type="button"
                onClick={() => setShowMobileNav(false)}
                className="text-xs text-slate-500 font-semibold"
              >
                Tutup
              </button>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs">
              <span className="font-semibold text-slate-700">Ukuran Teks</span>
              <div className="flex items-center rounded-lg border border-slate-300 overflow-hidden">
                {(
                  [
                    ["sm", "A-"],
                    ["md", "A"],
                    ["lg", "A+"],
                  ] as const
                ).map(([size, label]) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setFontScale(size)}
                    className={`px-2.5 py-1 font-semibold cursor-pointer ${
                      fontScale === size
                        ? "bg-blue-700 text-white"
                        : "bg-white text-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {questions.map((q, idx) => {
                const answered = isQuestionAnswered(q, answers[q.id]);
                const isFlag = Boolean(flagged[q.id]);
                const isCurrent = idx === currentIdx;
                let cls = "border-slate-300 bg-white text-slate-700";
                if (isCurrent) cls = "border-blue-700 bg-blue-700 text-white font-bold";
                else if (isFlag) cls = "border-amber-400 bg-amber-100 text-amber-900 font-bold";
                else if (answered) cls = "border-green-500 bg-green-100 text-green-800 font-bold";

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setCurrentIdx(idx);
                      setShowMobileNav(false);
                    }}
                    className={`h-10 rounded-lg border text-xs ${cls}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowMobileNav(false);
                setShowConfirmSubmit(true);
              }}
              className="w-full rounded-xl bg-green-600 text-white py-2.5 text-sm font-bold"
            >
              Selesai &amp; Kumpulkan Ujian
            </button>
          </div>
        </div>
      )}

      {/* MODAL KONFIRMASI KUMPULKAN */}
      {showConfirmSubmit && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-bold text-lg text-slate-900">
              Kumpulkan Jawaban Ujian?
            </h3>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm space-y-1">
              <p>
                Sudah dijawab:{" "}
                <strong className="text-green-700">
                  {answeredCount} dari {questions.length} soal
                </strong>
              </p>
              {questions.length - answeredCount > 0 && (
                <p className="text-red-600 font-medium">
                  Belum dijawab: {questions.length - answeredCount} soal
                </p>
              )}
              {flaggedCount > 0 && (
                <p className="text-amber-700 font-medium">
                  Ditandai ragu-ragu: {flaggedCount} soal
                </p>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Setelah dikumpulkan, jawaban tidak dapat diubah lagi.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowConfirmSubmit(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Periksa Lagi
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitExam()}
                className="rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-50 px-5 py-2 text-sm font-bold text-white cursor-pointer"
              >
                {submitting ? "Menilai..." : "Ya, Kumpulkan"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ZOOM LIGHTBOX GAMBAR */}
      {zoomImageUrl && (
        <div
          onClick={() => setZoomImageUrl(null)}
          className="fixed inset-0 z-50 bg-black/85 flex flex-col items-center justify-center p-4 cursor-zoom-out"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomImageUrl}
            alt="Perbesar gambar soal"
            className="max-w-full max-h-[85vh] rounded-lg bg-white p-1 object-contain"
          />
          <span className="text-xs text-slate-300 mt-3">
            Ketuk di mana saja untuk menutup
          </span>
        </div>
      )}
    </main>
  );
}
