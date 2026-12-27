import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/auth";
import ImportClient from "./ImportClient";

type PageProps = {
  searchParams: Promise<{ job?: string }>;
};

export default async function AdminImportPage({ searchParams }: PageProps) {
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");

  const resolved = await searchParams;
  const initialJobId =
    typeof resolved.job === "string" && resolved.job.trim()
      ? resolved.job.trim()
      : "";

  return <ImportClient initialJobId={initialJobId} />;
}
