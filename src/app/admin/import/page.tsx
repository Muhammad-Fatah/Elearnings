import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/auth";
import ImportClient from "./ImportClient";

export default async function AdminImportPage() {
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");

  return <ImportClient />;
}