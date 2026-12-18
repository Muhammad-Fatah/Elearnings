import Link from "next/link";
import type { Metadata } from "next";
import HomeJoinForm from "@/components/HomeJoinForm";

export const metadata: Metadata = {
  metadataBase: new URL("https://elearnings.muhammadfatah.my.id"),
  title: {
    default: "Elearnings",
    template: "%s | Elearnings",
  },
  description:
    "Platform ujian dan evaluasi belajar daring berbasis Computer-Based Test (CBT).",
  openGraph: {
    title: "Elearnings",
    description:
      "Masuk ke ruang ujian daring menggunakan kode ruang dari pengajar.",
    siteName: "Elearnings",
    locale: "id_ID",
    type: "website",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default function HomePage() {
  return (
    <main className="min-h-screen bg-slate-100 flex flex-col">
      <header className="bg-slate-900 text-white px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 64 64"
              fill="none"
              className="h-9 w-9 shrink-0"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="nav-elearnings-bg" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#2563EB" />
                  <stop offset="100%" stopColor="#1E3A8A" />
                </linearGradient>
              </defs>
              <rect width="64" height="64" rx="16" fill="url(#nav-elearnings-bg)" />
              <path
                d="M22 16H47L44 23H26V41H47L44 48H22C19.79 48 18 46.21 18 44V20C18 17.79 19.79 16 22 16Z"
                fill="#FFFFFF"
              />
              <path
                d="M29 28.5H44L41 35.5H29C28.45 35.5 28 35.05 28 34.5V29.5C28 28.95 28.45 28.5 29 28.5Z"
                fill="#38BDF8"
              />
            </svg>
            <div>
              <p className="font-bold text-base leading-tight tracking-tight">
                Elearnings
              </p>
              <p className="text-[11px] text-slate-400">
                Platform Ujian Daring
              </p>
            </div>
          </div>

          <Link
            href="/admin"
            className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition"
          >
            Login Pengajar / Admin
          </Link>
        </div>
      </header>

      <section className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md space-y-5">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs p-6 sm:p-8 space-y-6">
            <div className="text-center space-y-1.5">
              <h1 className="text-2xl font-extrabold text-slate-900">
                Masuk Ruang Ujian
              </h1>
              <p className="text-sm text-slate-500">
                Masukkan kode ruang yang dibagikan pengajar untuk memulai
                latihan atau ujian.
              </p>
            </div>

            <HomeJoinForm />

            <div className="pt-4 border-t border-slate-100 grid grid-cols-3 gap-2 text-center text-[11px] text-slate-500">
              <div className="rounded-lg bg-slate-50 py-2 px-1">
                <span className="block font-semibold text-slate-700">
                  Auto-Save
                </span>
                Jawaban aman
              </div>
              <div className="rounded-lg bg-slate-50 py-2 px-1">
                <span className="block font-semibold text-slate-700">
                  Multi-Tipe
                </span>
                PG, Kompleks, B/S
              </div>
              <div className="rounded-lg bg-slate-50 py-2 px-1">
                <span className="block font-semibold text-slate-700">
                  Responsif
                </span>
                Nyaman di HP
              </div>
            </div>
          </div>

          <p className="text-center text-xs text-slate-500">
            Pengajar ingin membuat atau mengelola paket soal?{" "}
            <Link
              href="/admin"
              className="font-semibold text-blue-700 hover:underline"
            >
              Buka Dashboard Admin →
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
