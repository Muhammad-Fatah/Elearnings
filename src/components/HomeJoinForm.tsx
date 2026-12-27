"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export default function HomeJoinForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleaned = code
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "");

    if (!cleaned) {
      setError("Masukkan kode ruang ujian terlebih dahulu.");
      return;
    }

    setChecking(true);
    setError("");

    try {
      const res = await fetch(`/api/exams/${encodeURIComponent(cleaned)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(data.error || "Kode ruang ujian tidak ditemukan.");
        return;
      }

      router.push(`/ujian/${encodeURIComponent(cleaned)}`);
    } catch {
      setError("Gagal terhubung ke server. Periksa koneksi internet Anda.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="exam-code"
          className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5"
        >
          Kode Ruang Ujian
        </label>
        <input
          id="exam-code"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={24}
          disabled={checking}
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            if (error) setError("");
          }}
          placeholder="Contoh: 9AE722"
          className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-center font-mono text-lg font-bold tracking-widest uppercase text-slate-900 placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 text-center font-medium"
        >
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={checking || !code.trim()}
        className="w-full rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white py-3 text-sm font-bold transition cursor-pointer"
      >
        {checking ? "Memeriksa Kode Ruang..." : "Masuk ke Ruang Ujian →"}
      </button>
    </form>
  );
}
