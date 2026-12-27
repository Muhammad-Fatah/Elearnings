import Link from "next/link";

export default function NotFound() {
  return (
    <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs max-w-md w-full p-8 text-center space-y-4">
        <div className="mx-auto h-14 w-14 rounded-2xl bg-slate-900 text-white flex items-center justify-center font-mono text-xl font-extrabold">
          404
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-slate-900">
            Halaman atau Kode Ruang Tidak Ditemukan
          </h1>
          <p className="text-sm text-slate-600">
            Pastikan tautan atau kode ruang ujian yang Anda masukkan sudah benar
            dan paket ujian masih aktif.
          </p>
        </div>
        <div className="flex items-center justify-center gap-2.5 pt-2 flex-wrap">
          <Link
            href="/"
            className="rounded-xl bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 text-sm font-semibold transition"
          >
            ← Kembali ke Beranda
          </Link>
          <Link
            href="/admin"
            className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2.5 text-sm font-semibold transition"
          >
            Panel Pengajar
          </Link>
        </div>
      </div>
    </main>
  );
}
