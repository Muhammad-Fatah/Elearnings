import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getAdminSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CBT-Web";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Soal");
  sheet.columns = [
    { header: "No", key: "no", width: 6 },
    { header: "Tipe Soal", key: "questionType", width: 16 },
    { header: "Topik", key: "topic", width: 22 },
    { header: "Pertanyaan", key: "text", width: 52 },
    { header: "Opsi A", key: "optA", width: 26 },
    { header: "Opsi B", key: "optB", width: 26 },
    { header: "Opsi C", key: "optC", width: 26 },
    { header: "Opsi D", key: "optD", width: 26 },
    { header: "Opsi E", key: "optE", width: 20 },
    { header: "Kunci", key: "answer", width: 12 },
    { header: "Pembahasan", key: "explanation", width: 44 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E3A8A" },
  };
  headerRow.alignment = { vertical: "middle", horizontal: "center" };
  headerRow.height = 24;

  sheet.addRow({
    no: 1,
    questionType: "PG",
    topic: "Aljabar",
    text: "Jika $2x + 5 = 17$, maka nilai $x$ adalah...",
    optA: "$4$",
    optB: "$6$",
    optC: "$8$",
    optD: "$11$",
    optE: "",
    answer: "B",
    explanation: "Kurangi kedua ruas dengan 5 menjadi $2x = 12$, lalu $x = 6$.",
  });

  sheet.addRow({
    no: 2,
    questionType: "PG Kompleks",
    topic: "Sistem Gerak",
    text: "Pilih pernyataan yang benar mengenai jenis sendi manusia! (Jawaban benar lebih dari satu)",
    optA: "Sendi engsel bergerak satu arah seperti siku dan lutut",
    optB: "Sendi putar hanya berada di telapak tangan",
    optC: "Sendi peluru memungkinkan gerakan ke segala arah",
    optD: "",
    optE: "",
    answer: "A,C",
    explanation:
      "Sendi engsel bergerak satu arah dan sendi peluru bergerak ke segala arah.",
  });

  sheet.addRow({
    no: 3,
    questionType: "Benar/Salah",
    topic: "Sistem Pernapasan",
    text: "Tentukan Benar atau Salah untuk setiap pernyataan berikut mengenai organ pernapasan manusia!",
    optA: "Pertukaran oksigen dan karbon dioksida terjadi di alveolus",
    optB: "Bronkus berada di dalam rongga hidung",
    optC: "Rambut hidung berfungsi menyaring debu yang masuk bersama udara",
    optD: "",
    optE: "",
    answer: "B,S,B",
    explanation:
      "Pernyataan 1 dan 3 benar; pernyataan 2 salah karena bronkus merupakan cabang trakea menuju paru-paru.",
  });

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      row.alignment = { vertical: "top", wrapText: true };
    }
  });

  const metaSheet = workbook.addWorksheet("Info Ujian");
  metaSheet.columns = [
    { header: "Pengaturan", key: "key", width: 24 },
    { header: "Nilai", key: "value", width: 40 },
    { header: "Keterangan", key: "note", width: 48 },
  ];

  const metaHeader = metaSheet.getRow(1);
  metaHeader.font = { bold: true, color: { argb: "FFFFFFFF" } };
  metaHeader.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0F172A" },
  };
  metaHeader.height = 24;

  metaSheet.addRows([
    {
      key: "Judul Ujian",
      value: "Latihan Ujian CBT",
      note: "Nama paket yang tampil ke siswa",
    },
    {
      key: "Mata Pelajaran",
      value: "IPAS",
      note: "Contoh: Matematika, Bahasa Indonesia, IPAS",
    },
    {
      key: "Tingkat",
      value: "Kelas 6 SD",
      note: "Contoh: Kelas 6 SD, Kelas 9 SMP, Kelas 12 SMA",
    },
    {
      key: "Durasi (Menit)",
      value: 60,
      note: "Angka menit pengerjaan",
    },
    {
      key: "KKM",
      value: 75,
      note: "Nilai minimal lulus (0-100)",
    },
    {
      key: "Panduan Tipe Soal",
      value: "PG | PG Kompleks | Benar/Salah",
      note: "Kunci PG: C | Kunci PG Kompleks: A,C | Kunci Benar/Salah: B,S,B",
    },
  ]);

  const arrayBuffer = await workbook.xlsx.writeBuffer();

  return new NextResponse(new Uint8Array(arrayBuffer as ArrayBuffer), {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="template-soal-cbt.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
