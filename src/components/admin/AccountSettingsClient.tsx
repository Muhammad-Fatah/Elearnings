"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { getPasswordStrength } from "@/lib/password-policy";

export interface AccountProfileData {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "TEACHER";
  lastLoginAt: string | null;
  createdAt: string;
  examCount: number;
}

interface Props {
  initialProfile: AccountProfileData;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Belum tercatat";
  try {
    return new Intl.DateTimeFormat("id-ID", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function AccountSettingsClient({ initialProfile }: Props) {
  const router = useRouter();

  // Profil state
  const [savedEmail, setSavedEmail] = useState(initialProfile.email);
  const [name, setName] = useState(initialProfile.name);
  const [email, setEmail] = useState(initialProfile.email);
  const [profilePassword, setProfilePassword] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileSuccess, setProfileSuccess] = useState("");

  // Ganti password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState("");
  const [pwdSuccess, setPwdSuccess] = useState("");

  // Logout all state
  const [revokingAll, setRevokingAll] = useState(false);
  const [revokeError, setRevokeError] = useState("");

  const emailChanged =
    email.trim().toLowerCase() !== savedEmail.trim().toLowerCase();
  const strength = getPasswordStrength(newPassword);

  async function handleSaveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setProfileError("");
    setProfileSuccess("");
    setProfileSaving(true);

    try {
      const res = await fetch("/api/admin/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          currentPassword: emailChanged ? profilePassword : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProfileError(data.error || "Gagal menyimpan perubahan profil.");
        return;
      }

      setSavedEmail(data.user.email);
      setEmail(data.user.email);
      setName(data.user.name);
      setProfilePassword("");
      setProfileSuccess("Profil akun berhasil diperbarui.");
      router.refresh();
    } catch {
      setProfileError("Gagal terhubung ke server.");
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPwdError("");
    setPwdSuccess("");

    if (newPassword !== confirmPassword) {
      setPwdError("Konfirmasi kata sandi baru tidak cocok.");
      return;
    }

    setPwdSaving(true);
    try {
      const res = await fetch("/api/admin/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwdError(data.error || "Gagal mengubah kata sandi.");
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwdSuccess(
        data.message ||
          "Kata sandi berhasil diperbarui. Sesi perangkat lain telah dicabut."
      );
    } catch {
      setPwdError("Gagal terhubung ke server.");
    } finally {
      setPwdSaving(false);
    }
  }

  async function handleLogoutAll() {
    const confirmed = window.confirm(
      "Keluar dari semua perangkat? Anda akan diminta masuk ulang di perangkat ini juga."
    );
    if (!confirmed) return;

    setRevokingAll(true);
    setRevokeError("");
    try {
      const res = await fetch("/api/admin/account/logout-all", {
        method: "POST",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setRevokeError(data.error || "Gagal mencabut sesi aktif.");
        return;
      }
      router.replace("/admin/login?reason=logged_out_all");
      router.refresh();
    } catch {
      setRevokeError("Gagal terhubung ke server.");
    } finally {
      setRevokingAll(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* RINGKASAN AKUN */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex items-center justify-between flex-wrap gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-bold text-slate-900">{name}</h2>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                initialProfile.role === "ADMIN"
                  ? "bg-purple-100 text-purple-800"
                  : "bg-blue-100 text-blue-800"
              }`}
            >
              {initialProfile.role === "ADMIN" ? "Administrator" : "Pengajar"}
            </span>
          </div>
          <p className="text-xs text-slate-500">{savedEmail}</p>
        </div>

        <div className="flex items-center gap-5 text-xs text-slate-600 flex-wrap">
          <div>
            <span className="block text-[11px] text-slate-400">Paket Ujian</span>
            <span className="font-bold text-slate-800">
              {initialProfile.examCount} paket
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-slate-400">
              Login Terakhir
            </span>
            <span className="font-semibold text-slate-800">
              {formatDateTime(initialProfile.lastLoginAt)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-slate-400">Terdaftar</span>
            <span className="font-semibold text-slate-800">
              {formatDateTime(initialProfile.createdAt)}
            </span>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* FORM PROFIL */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="font-bold text-slate-900">Informasi Profil</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Perbarui nama tampilan atau alamat email login Anda.
            </p>
          </div>

          {profileError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {profileError}
            </div>
          )}
          {profileSuccess && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
              {profileSuccess}
            </div>
          )}

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label
                htmlFor="profile-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Nama Lengkap
              </label>
              <input
                id="profile-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="profile-email"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Alamat Email
              </label>
              <input
                id="profile-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {emailChanged && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3.5 space-y-2">
                <p className="text-xs font-semibold text-amber-900">
                  Konfirmasi Perubahan Email
                </p>
                <p className="text-[11px] text-amber-800">
                  Masukkan kata sandi saat ini untuk memverifikasi perubahan
                  alamat email.
                </p>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={profilePassword}
                  onChange={(e) => setProfilePassword(e.target.value)}
                  placeholder="Kata sandi saat ini"
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={profileSaving}
              className="rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2.5 text-sm font-semibold transition cursor-pointer"
            >
              {profileSaving ? "Menyimpan..." : "Simpan Profil"}
            </button>
          </form>
        </section>

        {/* FORM GANTI KATA SANDI */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-900">Ganti Kata Sandi</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Minimal 8 karakter dengan kombinasi huruf dan angka.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPasswords((prev) => !prev)}
              className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer shrink-0"
            >
              {showPasswords ? "Sembunyikan" : "Lihat sandi"}
            </button>
          </div>

          {pwdError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {pwdError}
            </div>
          )}
          {pwdSuccess && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
              {pwdSuccess}
            </div>
          )}

          <form onSubmit={handleChangePassword} className="space-y-3.5">
            <div>
              <label
                htmlFor="current-password"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Kata Sandi Saat Ini
              </label>
              <input
                id="current-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="new-password"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Kata Sandi Baru
              </label>
              <input
                id="new-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimal 8 karakter (huruf & angka)"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              {newPassword && (
                <div className="mt-2 space-y-1">
                  <div className="grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((level) => (
                      <div
                        key={level}
                        className={`h-1.5 rounded-full transition-colors ${
                          strength.score >= level
                            ? strength.score <= 1
                              ? "bg-red-500"
                              : strength.score === 2
                                ? "bg-amber-500"
                                : strength.score === 3
                                  ? "bg-blue-600"
                                  : "bg-emerald-600"
                            : "bg-slate-200"
                        }`}
                      />
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-600">
                    Kekuatan sandi:{" "}
                    <span className="font-semibold text-slate-800">
                      {strength.label}
                    </span>
                  </p>
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="confirm-password"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Konfirmasi Kata Sandi Baru
              </label>
              <input
                id="confirm-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={pwdSaving}
              className="rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white px-4 py-2.5 text-sm font-semibold transition cursor-pointer"
            >
              {pwdSaving ? "Memperbarui..." : "Perbarui Kata Sandi"}
            </button>
          </form>
        </section>
      </div>

      {/* KEAMANAN SESI */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 flex items-center justify-between flex-wrap gap-4">
        <div className="space-y-1 max-w-xl">
          <h3 className="font-bold text-slate-900">Keamanan Sesi Login</h3>
          <p className="text-xs text-slate-500">
            Jika Anda pernah masuk dari komputer lab atau perangkat lain dan
            lupa keluar, cabut seluruh sesi aktif sekarang. Semua perangkat
            wajib masuk kembali dengan kata sandi.
          </p>
          {revokeError && (
            <p className="text-xs font-medium text-red-600 pt-1">
              {revokeError}
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={revokingAll}
          onClick={handleLogoutAll}
          className="rounded-xl border border-red-300 bg-red-50 hover:bg-red-100 disabled:opacity-50 text-red-700 px-4 py-2.5 text-xs font-bold transition cursor-pointer shrink-0"
        >
          {revokingAll ? "Memproses..." : "Keluar dari Semua Perangkat"}
        </button>
      </section>
    </div>
  );
}
