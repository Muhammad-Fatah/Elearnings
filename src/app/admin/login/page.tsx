import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getAdminSession, sanitizeNextPath } from "@/lib/auth";
import AdminLoginForm from "@/components/admin/AdminLoginForm";

export const metadata: Metadata = {
  title: "Masuk Panel Pengajar",
  description: "Masuk dengan akun pengajar untuk mengelola paket ujian Elearnings.",
};

type PageProps = {
  searchParams: Promise<{ next?: string; reason?: string }>;
};

export default async function AdminLoginPage({ searchParams }: PageProps) {
  const resolved = await searchParams;
  const safeNext = sanitizeNextPath(resolved.next, "/admin");

  const session = await getAdminSession();
  if (session) {
    redirect(safeNext);
  }

  const reason = typeof resolved.reason === "string" ? resolved.reason : "";
  return <AdminLoginForm nextPath={safeNext} reason={reason} />;
}
