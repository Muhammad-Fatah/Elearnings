import { redirect } from "next/navigation";
import { buildLoginRedirectUrl, getAdminSession } from "@/lib/auth";
import ImportClient from "./ImportClient";

type PageProps = {
  searchParams: Promise<{ job?: string }>;
};

export default async function AdminImportPage({ searchParams }: PageProps) {
  const resolved = await searchParams;
  const initialJobId =
    typeof resolved.job === "string" && resolved.job.trim()
      ? resolved.job.trim()
      : "";

  const session = await getAdminSession();
  if (!session) {
    const nextPath = initialJobId
      ? `/admin/import?job=${encodeURIComponent(initialJobId)}`
      : "/admin/import";
    redirect(buildLoginRedirectUrl(nextPath));
  }

  return <ImportClient initialJobId={initialJobId} />;
}
