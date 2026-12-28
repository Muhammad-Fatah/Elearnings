"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";

export interface ManagedUserItem {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "TEACHER";
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  examCount: number;
  importJobCount: number;
}

interface Props {
  currentUserId: string;
  initialUsers: ManagedUserItem[];
}

function generateStrongPassword(length = 12): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  const pick = (pool: string) => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return pool[arr[0] % pool.length];
  };
  const chars = [pick(upper), pick(lower), pick(digits), pick(digits)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Belum pernah";
  try {
    return new Intl.DateTimeFormat("id-ID", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function UserManagementClient({
  currentUserId,
  initialUsers,
}: Props) {
  const [users, setUsers] = useState<ManagedUserItem[]>(initialUsers);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<
    "ALL" | "ACTIVE" | "INACTIVE" | "ADMIN"
  >("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedCred, setCopiedCred] = useState(false);

  // Modal tambah akun
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"TEACHER" | "ADMIN">("TEACHER");
  const [newPassword, setNewPassword] = useState("");
  const [createLoading, setCreateLoading] = useState(false);
  const [createError, setCreateError] = useState("");

  // Banner kredensial yang baru dibuat / direset agar mudah disalin
  const [recentCredential, setRecentCredential] = useState<{
    title: string;
    email: string;
    password: string;
  } | null>(null);

  // Modal reset kata sandi
  const [resetTarget, setResetTarget] = useState<ManagedUserItem | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState("");

  const stats = useMemo(
    () => ({
      total: users.length,
      active: users.filter((u) => u.isActive).length,
      inactive: users.filter((u) => !u.isActive).length,
      admins: users.filter((u) => u.role === "ADMIN").length,
    }),
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (filterMode === "ACTIVE" && !u.isActive) return false;
      if (filterMode === "INACTIVE" && u.isActive) return false;
      if (filterMode === "ADMIN" && u.role !== "ADMIN") return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, filterMode]);

  function openCreateModal() {
    setNewName("");
    setNewEmail("");
    setNewRole("TEACHER");
    setNewPassword(generateStrongPassword());
    setCreateError("");
    setShowCreateModal(true);
  }

  function openResetModal(user: ManagedUserItem) {
    setResetTarget(user);
    setResetPassword(generateStrongPassword());
    setResetError("");
  }

  async function copyCredentialBanner() {
    if (!recentCredential) return;
    const text = `Email: ${recentCredential.email}\nKata Sandi: ${recentCredential.password}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCred(true);
      setTimeout(() => setCopiedCred(false), 2000);
    } catch {
      window.prompt("Salin informasi login berikut:", text);
    }
  }

  async function handleCreateUser(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setCreateError("");
    setCreateLoading(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          email: newEmail.trim().toLowerCase(),
          role: newRole,
          password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCreateError(data.error || "Gagal menambahkan akun.");
        return;
      }

      setUsers((prev) => [...prev, data.user]);
      setRecentCredential({
        title: `Akun baru untuk ${data.user.name} berhasil dibuat`,
        email: data.user.email,
        password: newPassword,
      });
      setShowCreateModal(false);
      setNotice("");
      setError("");
    } catch {
      setCreateError("Gagal terhubung ke server.");
    } finally {
      setCreateLoading(false);
    }
  }

  async function handleResetPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError("");
    setResetLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${resetTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: resetPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResetError(data.error || "Gagal mereset kata sandi.");
        return;
      }

      setRecentCredential({
        title: `Kata sandi ${resetTarget.name} berhasil direset (sesi lama dicabut)`,
        email: resetTarget.email,
        password: resetPassword,
      });
      setResetTarget(null);
      setError("");
    } catch {
      setResetError("Gagal terhubung ke server.");
    } finally {
      setResetLoading(false);
    }
  }

  async function handleToggleActive(user: ManagedUserItem) {
    const nextActive = !user.isActive;
    if (!nextActive) {
      const ok = window.confirm(
        `Nonaktifkan akun ${user.name} (${user.email})? Pengguna ini tidak akan bisa login dan sesi aktifnya langsung dicabut.`
      );
      if (!ok) return;
    }

    setBusyId(user.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Gagal mengubah status akun.");
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === user.id ? data.user : u)));
      setNotice(
        nextActive
          ? `Akun ${user.name} telah diaktifkan kembali.`
          : `Akun ${user.name} telah dinonaktifkan.`
      );
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleRole(user: ManagedUserItem) {
    const nextRole = user.role === "ADMIN" ? "TEACHER" : "ADMIN";
    const ok = window.confirm(
      `Ubah role ${user.name} menjadi ${nextRole === "ADMIN" ? "Administrator" : "Pengajar"}?`
    );
    if (!ok) return;

    setBusyId(user.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: nextRole }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Gagal mengubah role akun.");
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === user.id ? data.user : u)));
      setNotice(
        `Role ${user.name} diubah menjadi ${nextRole === "ADMIN" ? "Administrator" : "Pengajar"}.`
      );
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteUser(user: ManagedUserItem) {
    const ok = window.confirm(
      `Hapus permanen akun ${user.name} (${user.email})? Tindakan ini tidak dapat dibatalkan.`
    );
    if (!ok) return;

    setBusyId(user.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Gagal menghapus akun.");
        return;
      }
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      setNotice(`Akun ${user.name} telah dihapus.`);
    } catch {
      setError("Gagal terhubung ke server.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* RINGKASAN METRIK */}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Akun</p>
          <p className="text-2xl font-extrabold text-slate-900 mt-1">
            {stats.total}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Aktif</p>
          <p className="text-2xl font-extrabold text-emerald-700 mt-1">
            {stats.active}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Nonaktif</p>
          <p className="text-2xl font-extrabold text-slate-500 mt-1">
            {stats.inactive}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Administrator</p>
          <p className="text-2xl font-extrabold text-purple-700 mt-1">
            {stats.admins}
          </p>
        </div>
      </section>

      {/* BANNER KREDENSIAL BARU / RESET */}
      {recentCredential && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-300 p-4 flex items-start justify-between flex-wrap gap-3">
          <div className="space-y-1 text-xs text-emerald-950">
            <p className="font-bold">{recentCredential.title}</p>
            <p className="text-emerald-800">
              Catat atau bagikan kredensial ini secara aman (kata sandi hanya
              ditampilkan sekali):
            </p>
            <div className="mt-2 rounded-lg bg-white border border-emerald-200 px-3 py-2 font-mono text-xs text-slate-900 space-y-0.5">
              <p>Email: {recentCredential.email}</p>
              <p>Kata Sandi: {recentCredential.password}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={copyCredentialBanner}
              className="rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {copiedCred ? "✓ Tersalin" : "Salin Kredensial"}
            </button>
            <button
              type="button"
              onClick={() => setRecentCredential(null)}
              className="rounded-lg border border-emerald-300 hover:bg-emerald-100 text-emerald-900 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl bg-blue-50 border border-blue-200 px-4 py-3 text-xs font-medium text-blue-800">
          {notice}
        </div>
      )}

      {/* TOOLBAR */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama atau email pengajar..."
            className="w-64 max-w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-1 text-xs">
            {(
              [
                ["ALL", "Semua"],
                ["ACTIVE", "Aktif"],
                ["INACTIVE", "Nonaktif"],
                ["ADMIN", "Admin"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                  filterMode === key
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="rounded-lg bg-blue-700 hover:bg-blue-800 text-white px-4 py-2 text-xs font-bold transition cursor-pointer"
        >
          + Tambah Pengajar
        </button>
      </section>

      {/* DAFTAR AKUN */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">Pengajar</th>
                <th className="px-4 py-3 text-left">Role</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-center">Paket Ujian</th>
                <th className="px-4 py-3 text-left">Login Terakhir</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-xs text-slate-500"
                  >
                    Tidak ada akun yang cocok dengan filter pencarian.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((user) => {
                  const isSelf = user.id === currentUserId;
                  const isBusy = busyId === user.id;
                  return (
                    <tr key={user.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900 text-xs">
                          {user.name}{" "}
                          {isSelf && (
                            <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                              Anda
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-500">{user.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            user.role === "ADMIN"
                              ? "bg-purple-100 text-purple-800"
                              : "bg-blue-100 text-blue-800"
                          }`}
                        >
                          {user.role === "ADMIN" ? "Admin" : "Pengajar"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            user.isActive
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-slate-200 text-slate-600"
                          }`}
                        >
                          {user.isActive ? "Aktif" : "Nonaktif"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center text-xs font-semibold text-slate-700">
                        {user.examCount}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {formatDateTime(user.lastLoginAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {isSelf ? (
                            <Link
                              href="/admin/account"
                              className="rounded-md border border-slate-300 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                            >
                              Kelola di Akun
                            </Link>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openResetModal(user)}
                                className="rounded-md border border-slate-300 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 disabled:opacity-50 cursor-pointer"
                              >
                                Reset Sandi
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleRole(user)}
                                className="rounded-md border border-slate-300 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 disabled:opacity-50 cursor-pointer"
                              >
                                {user.role === "ADMIN"
                                  ? "Jadikan Pengajar"
                                  : "Jadikan Admin"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleActive(user)}
                                className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50 cursor-pointer ${
                                  user.isActive
                                    ? "border-amber-300 text-amber-800 hover:bg-amber-50"
                                    : "border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                                }`}
                              >
                                {user.isActive ? "Nonaktifkan" : "Aktifkan"}
                              </button>
                              {user.examCount === 0 && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteUser(user)}
                                  className="rounded-md border border-red-200 text-red-700 hover:bg-red-50 px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                                >
                                  Hapus
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* MODAL TAMBAH PENGAJAR */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2
                id="create-user-title"
                className="font-bold text-slate-900 text-sm"
              >
                Tambah Akun Pengajar Baru
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-700 text-sm font-bold px-1.5 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="p-5 space-y-4">
              {createError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-medium text-red-700">
                  {createError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nama Lengkap
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Contoh: Ibu Siti Rahma"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Alamat Email
                </label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="guru@sekolah.sch.id"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Role Akun
                </label>
                <select
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(
                      e.target.value === "ADMIN" ? "ADMIN" : "TEACHER"
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="TEACHER">
                    Pengajar (Kelola paket ujian sendiri)
                  </option>
                  <option value="ADMIN">
                    Administrator (Bisa kelola akun pengajar)
                  </option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Kata Sandi Awal
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewPassword(generateStrongPassword())}
                    className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                  >
                    Acak ulang
                  </button>
                </div>
                <input
                  type="text"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Minimal 8 karakter dengan kombinasi huruf dan angka.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-300 hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={createLoading}
                  className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2 text-xs font-bold cursor-pointer"
                >
                  {createLoading ? "Menyimpan..." : "Buat Akun"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL RESET SANDI */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-pwd-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2
                id="reset-pwd-title"
                className="font-bold text-slate-900 text-sm"
              >
                Reset Kata Sandi
              </h2>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="text-slate-400 hover:text-slate-700 text-sm font-bold px-1.5 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleResetPassword} className="p-5 space-y-4">
              <p className="text-xs text-slate-600">
                Tetapkan kata sandi baru untuk{" "}
                <span className="font-bold text-slate-900">
                  {resetTarget.name}
                </span>{" "}
                ({resetTarget.email}). Sesi aktif akun ini akan otomatis
                dicabut.
              </p>

              {resetError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-medium text-red-700">
                  {resetError}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Kata Sandi Baru
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetPassword(generateStrongPassword())}
                    className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                  >
                    Acak ulang
                  </button>
                </div>
                <input
                  type="text"
                  required
                  minLength={8}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="rounded-lg border border-slate-300 hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={resetLoading}
                  className="rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white px-4 py-2 text-xs font-bold cursor-pointer"
                >
                  {resetLoading ? "Menyimpan..." : "Simpan Kata Sandi Baru"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
