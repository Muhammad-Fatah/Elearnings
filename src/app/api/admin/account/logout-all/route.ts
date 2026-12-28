import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { clearSession, getAdminSession } from "@/lib/auth";

export async function POST() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Belum login." }, { status: 401 });
  }

  try {
    await prisma.user.update({
      where: { id: session.userId },
      data: { tokenVersion: { increment: 1 } },
    });
    await clearSession();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/account/logout-all POST] Error:", err);
    return NextResponse.json(
      { error: "Gagal mencabut sesi aktif." },
      { status: 500 }
    );
  }
}
