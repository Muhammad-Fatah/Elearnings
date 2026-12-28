"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";

interface Props {
  nextPath: string;
  reason?: string;
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m <= 0) return `${s} detik`;
  return `${m} menit ${String(s).padStart(2, "0")} detik`;
}

export default function AdminLoginForm({ nextPath, reason = "" }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [error, setError] = useState("");
  const [lockSeconds, setLockSeconds] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds]);

  function handlePasswordKeyEvent(e: KeyboardEvent<HTMLInputElement>) {
    if (typeof e.getModifierState === "function") {
      setCapsLockOn(e.getModifierState("CapsLock"));
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lockSeconds > 0) return;

    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, rememberMe }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (
          res.status === 429 &&
          typeof data.retryAfterSeconds === "number" &&
          data.retryAfterSeconds > 0
        ) {
          setLockSeconds(Math.ceil(data.retryAfterSeconds));
        }
        setError(data.error || "Gagal masuk ke akun pengajar.");
        return;
      }

      router.replace(nextPath || "/admin");
      router.refresh();
    } catch {
      setError("Gagal terhubung ke server. Periksa koneksi internet Anda.");
    } finally {
      setLoading(false);
    }
  }

  const infoBanner =
    reason === "logged_out_all"
      ? "Semua sesi aktif pada akun Anda telah dicabut. Silakan masuk kembali."
      : reason === "password_changed"
        ? "Kata sandi berhasil diubah. Silakan masuk dengan kata sandi baru."
        : nextPath !== "/admin"
          ? "Silakan masuk terlebih dahulu untuk melanjutkan ke halaman yang diminta."
          : "";

  return (
    <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="bg-slate-900 text-white px-6 py-5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 64 64"
                fill="none"
                className="h-9 w-9 shrink-0"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    id="login-elearnings-bg"
                    x1="0"
                    y1="0"
                    x2="64"
                    y2="64"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stopColor="#2563EB" />
                    <stop offset="100%" stopColor="#1E3A8A" />
                  </linearGradient>
                </defs>
                <rect
                  width="64"
                  height="64"
                  rx="16"
                  fill="url(#login-elearnings-bg)"
                />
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
                <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-300">
                  Elearnings
                </p>
                <h1 className="text-lg font-bold leading-tight">
                  Masuk Panel Pengajar
                </h1>
              </div>
            </div>
            <Link
              href="/"
              className="rounded-lg border border-slate-700 hover:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition shrink-0"
            >
              ← Beranda
            </Link>
          </div>

          <div className="p-6">
            <p className="text-xs text-slate-500 mb-5">
              Masuk dengan akun pengajar untuk mengelola paket ujian, bank soal,
              dan laporan evaluasi peserta.
            </p>

            {infoBanner && !error && (
              <div
                role="status"
                className="mb-4 rounded-lg bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs font-medium text-blue-800"
              >
                {infoBanner}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700 space-y-1"
              >
                <p>{error}</p>
                {lockSeconds > 0 && (
                  <p className="font-mono text-[11px] text-red-800">
                    Coba lagi dalam {formatCountdown(lockSeconds)}.
                  </p>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Alamat Email
                </label>
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  required
                  disabled={loading || lockSeconds > 0}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error && lockSeconds === 0) setError("");
                  }}
                  placeholder="pengajar@sekolah.sch.id"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50 disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Kata Sandi
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    disabled={loading || lockSeconds > 0}
                    value={password}
                    onKeyUp={handlePasswordKeyEvent}
                    onKeyDown={handlePasswordKeyEvent}
                    onBlur={() => setCapsLockOn(false)}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error && lockSeconds === 0) setError("");
                    }}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-20 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    aria-label={
                      showPassword
                        ? "Sembunyikan kata sandi"
                        : "Tampilkan kata sandi"
                    }
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500 hover:text-slate-800 px-1.5 py-1 cursor-pointer"
                  >
                    {showPassword ? "Sembunyi" : "Lihat"}
                  </button>
                </div>
                {capsLockOn && (
                  <p className="mt-1.5 text-[11px] font-medium text-amber-700">
                    Perhatian: tombol Caps Lock sedang aktif.
                  </p>
                )}
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  disabled={loading || lockSeconds > 0}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>
                  <span className="font-semibold text-slate-700">
                    Ingat saya di perangkat ini (7 hari)
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Jika tidak dicentang, sesi berakhir otomatis dalam 12 jam.
                  </span>
                </span>
              </label>

              <button
                type="submit"
                disabled={loading || lockSeconds > 0}
                className="w-full rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-bold py-2.5 text-sm transition cursor-pointer"
              >
                {loading
                  ? "Memverifikasi..."
                  : lockSeconds > 0
                    ? `Terkunci (${formatCountdown(lockSeconds)})`
                    : "Masuk ke Dashboard →"}
              </button>
            </form>
          </div>
        </div>

        <p className="text-center text-xs text-slate-500">
          Peserta ingin mengikuti ujian?{" "}
          <Link href="/" className="font-semibold text-blue-700 hover:underline">
            Masukkan Kode Ruang di Beranda
          </Link>
        </p>
      </div>
    </main>
  );
}
