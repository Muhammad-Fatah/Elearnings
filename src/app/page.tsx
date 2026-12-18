import Link from "next/link";
import type { Metadata } from "next";
import HomeJoinForm from "@/components/HomeJoinForm";

export const metadata: Metadata = {
  title: "Portal Ujian CBT",
  description: "Masuk ke ruang ujian CBT menggunakan kode ruang dari pengajar.",
};

export default function HomePage() {
  return (
    <main className="min-h-screen bg-slate-100 flex flex-col">
      <header className="bg-slate-900 text-white px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 font-bold text-sm">
              CBT
            </span>
            <div>
              <p className="font-bold text-sm leading-tight">Portal Ujian CBT</p>
              <p className="text-[11px] text-slate-400">
                Computer-Based Test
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
