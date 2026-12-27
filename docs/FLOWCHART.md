# Flowchart & Arsitektur Sistem — Elearnings (CBT-Web)

Dokumen ini memetakan alur kerja sistem **Elearnings (Platform Ujian Daring / CBT)** secara menyeluruh, mencakup perspektif **Pengajar (Admin)**, **Peserta (Siswa)**, **Pipeline Impor Soal & Rekonsiliasi Kunci Jawaban**, serta **Struktur Data**.

---

## 1. Arsitektur & Alur Sistem Menyeluruh (High-Level Overview)

![Arsitektur Sistem & Alur Menyeluruh](./flowcharts/01-arsitektur-sistem.png)

<details>
<summary>Lihat sumber Mermaid</summary>

```mermaid
flowchart LR
    subgraph Aktor["Pengguna"]
        Admin(["Pengajar / Admin"])
        Siswa(["Peserta / Siswa"])
    end

    subgraph Frontend["Next.js App Router (UI)"]
        Home["Beranda Masuk Ruang (/)"]
        AdminUI["Dashboard, Impor, Editor & Rekap (/admin/*)"]
        ExamUI["Ruang Ujian & Pembahasan (/ujian/[code])"]
    end

    subgraph Backend["Next.js API & Worker Layer"]
        AuthAPI["Auth JWT Session (/api/admin/login)"]
        ImportAPI["Import Queue & Excel Parser (/api/admin/import-jobs)"]
        Worker["Async Import Worker (Chunk 5 Hal, Semaphore RAM)"]
        ExamAPI["Exam Engine & Grading (/api/exams/[code]/*)"]
        MediaAPI["Media & Crop Storage (/api/uploads/*)"]
    end

    subgraph External["Layanan & Penyimpanan"]
        Gemini[("Gemini AI API (Vision + JSON Schema)")]
        DB[("SQLite + Prisma (WAL Mode)")]
        Disk[("Local Storage (uploads/)")]
    end

    Admin --> AdminUI
    Siswa --> Home --> ExamUI

    AdminUI --> AuthAPI --> DB
    AdminUI --> ImportAPI --> DB
    AdminUI --> MediaAPI --> Disk
    ImportAPI -. "Picu background job" .-> Worker
    Worker --> Gemini
    Worker --> DB
    Worker --> Disk

    ExamUI --> ExamAPI --> DB
    ExamUI --> MediaAPI
```

</details>

---

## 2. Alur Kerja Pengajar / Admin

![Flowchart Alur Kerja Pengajar / Admin](./flowcharts/02-alur-pengajar-admin.png)

<details>
<summary>Lihat sumber Mermaid</summary>

```mermaid
flowchart TD
    Start(["Mulai"]) --> Login["Login Admin (/admin/login)"]
    Login --> AuthCheck{"Kredensial Valid?"}
    AuthCheck -- "Tidak" --> Login
    AuthCheck -- "Ya (Set Cookie JWT)" --> Dash["Dashboard Admin (/admin)"]

    Dash --> Action{"Pilih Aksi"}

    Action -- "Buat Paket Baru" --> ImportPage["Halaman Impor (/admin/import)"]
    ImportPage --> Method{"Metode Input"}
    Method -- "Template Excel/CSV" --> ExcelFast["Parsing Lokal Instan (0 Token AI)"]
    Method -- "PDF / Foto / Excel Bebas" --> JobQueue["Antrean Background Worker (Maks. 100 Halaman)"]
    Method -- "Paste JSON" --> JsonVal["Validasi Skema Zod"]

    ExcelFast --> Editor["Editor Paket Soal (/admin/exams/[id]/edit)"]
    JobQueue --> Editor
    JsonVal --> Editor

    Action -- "Edit Paket" --> Editor
    Action -- "Duplikasi Paket" --> Dup["Salin Paket & Soal (Status DRAFT)"] --> Dash
    Action -- "Ekspor Excel" --> ExpXls["Unduh File .xlsx"] --> Dash
    Action -- "Lihat Rekap" --> Results["Rekap Nilai & Analisis Soal (/admin/exams/[id]/results)"]

    Editor --> EditLoop["Verifikasi Soal, Badge Kunci, Crop Gambar & Pratinjau"]
    EditLoop --> AppendCheck{"Tambah Soal Susulan?"}
    AppendCheck -- "Ya (Manual / File)" --> EditLoop
    AppendCheck -- "Tidak" --> SaveChoice{"Simpan Sebagai"}

    SaveChoice -- "Simpan Draft" --> SaveDraft["Simpan DB (Status: DRAFT)"] --> EditLoop
    SaveChoice -- "Publish" --> Publish["Terbitkan Paket (Status: PUBLISHED)"] --> ShareCode["Bagikan Kode Ruang & Tautan /ujian/[code]"] --> Dash

    Results --> ExportCsv["Unduh Rekap Nilai CSV"]
    Results --> CloseExam{"Tutup Sesi Ujian?"}
    CloseExam -- "Ya" --> Closed["Status: CLOSED (Blokir Submit Baru)"] --> Dash
    CloseExam -- "Tidak" --> Dash
```

</details>

---

## 3. Pipeline Impor Soal AI & Rekonsiliasi Kunci Jawaban

Pipeline ini dirancang hemat RAM (aman untuk VPS 2 GB), tahan putus koneksi (background job + polling), dan memastikan kunci jawaban bawaan dokumen tidak berubah saat dirender.

![Pipeline Impor Soal AI & Rekonsiliasi Kunci Jawaban](./flowcharts/03-pipeline-impor-ai-kunci.png)

<details>
<summary>Lihat sumber Mermaid</summary>

```mermaid
flowchart TD
    Upload(["Upload File PDF / Foto / Excel (Maks. 50 File, 90 MB)"]) --> RoleTag["Tandai Peran File: Lembar Soal atau Kunci Jawaban (Auto-deteksi nama file)"]
    RoleTag --> CheckTpl{"Semua File Template Excel/CSV Soal?"}

    CheckTpl -- "Ya" --> ParseTpl["parseSpreadsheetFile() + Ekstrak Gambar Tertanam"]
    ParseTpl --> CreateDraftFast["Buat Draft Exam di DB (Instan, 0 Token AI)"] --> OpenEditor(["Buka di Editor Paket Soal"])

    CheckTpl -- "Tidak" --> SaveDisk["Simpan File ke uploads/jobs/[jobId] & Hitung Halaman PDF"]
    SaveDisk --> PlanChunks["Buat ImportJob & ImportChunk (Per 5 Halaman + 1 Halaman Overlap)"]
    PlanChunks --> KickWorker["Picu Background Worker (Response 202 + Polling 2.5 dtk)"]

    KickWorker --> PreScan["Pre-scan PDF Soal via pdftotext (Deteksi Halaman Kunci Jawaban)"]
    PreScan --> HasKey{"Ada File Kunci atau Halaman Kunci PDF?"}

    HasKey -- "Ya" --> ExtractKey["Ekstrak Kunci Terstruktur JSON Schema (Batch 10 Hal, Maks. 40 Hal, temp=0.1)"]
    ExtractKey --> SaveKeyEnv["Simpan AnswerKeyEnvelope ke ImportJob"]
    HasKey -- "Tidak" --> RunChunks

    SaveKeyEnv --> RunChunks["Proses Pool Chunk Paralel (AI Concurrency = 2)"]

    subgraph ChunkProcess["Pemrosesan Per Chunk (1..N)"]
        RenderImg["Render PDF/Foto (150 DPI, 1600px) — Semaphore CPU/RAM = 1"]
        CallAI["Panggil Gemini API (temp=0.1, Reasoning-First: explanation sebelum kunci)"]
        DetectInline["Deteksi Kunci Inline/Visual (Bold, Stabilo, *, Centang, Tabel B/S) & Bounding Box"]
        ReconcileChunk["Rekonsiliasi Kunci Chunk (Official Key -> Inline Key -> answerLetters)"]
        AutoCrop["Auto-Crop Gambar Lokal via Sharp (Semaphore = 1)"]
        SaveChunk["Simpan Hasil Chunk & embeddedAnswerKeys ke DB"]

        RenderImg --> CallAI --> DetectInline --> ReconcileChunk --> AutoCrop --> SaveChunk
    end

    RunChunks --> ChunkProcess
    ChunkProcess --> AllDone{"Semua Chunk Berhasil?"}

    AllDone -- "Sebagian Gagal" --> Partial["Status: PARTIAL_FAILED"]
    Partial --> UserChoice{"Aksi Pengajar"}
    UserChoice -- "Ulangi Bagian Gagal" --> RunChunks
    UserChoice -- "Buka Hasil Sebagian" --> Finalize

    AllDone -- "Semua Gagal" --> Failed["Status: FAILED (Tampilkan Error & Opsi Retry)"]
    AllDone -- "Semua Selesai" --> Finalize["finalizeImportJob(): Gabung & Deduplikasi Overlap"]

    Finalize --> FinalKeySync["Terapkan Semua Kunci Resmi & embeddedAnswerKeys Secara Deterministik"]
    FinalKeySync --> PersistDraft["Simpan Draft Exam & Hapus Folder Sementara jobs/[jobId]"]
    PersistDraft --> OpenEditor
```

</details>

### Prioritas Penentuan Kunci Jawaban (Deterministik)
| Prioritas | Sumber Kunci | Perilaku Sistem |
| :---: | :--- | :--- |
| **1** | **File Kunci Terpisah (`role: "kunci"`)** atau **Halaman Kunci PDF** | Wajib diikuti 100% sesuai nomor soal (`sourceNumber`); diterapkan ulang secara deterministik saat finalisasi. |
| **2** | **Kunci Inline / Visual di Lembar Soal** (`Kunci: B`, bold, stabilo, `*`, `✓`, `☑`, tabel B/S terisi) | Diekstrak ke `documentKeyRaw`, diikuti 100%, dan teks/tanda kunci dibersihkan agar tidak bocor ke siswa. |
| **3** | **Analisis AI (Tanpa Kunci Dokumen)** | Model wajib menulis `explanation` lengkap lebih dulu (`temperature: 0.1`), baru menghasilkan `answerLetters` + indeks, lalu direkonsiliasi agar bebas off-by-one dan konsisten dengan kesimpulan. |

---

## 4. Alur Pengerjaan Ujian Peserta / Siswa

![Flowchart Alur Pengerjaan Ujian Peserta / Siswa](./flowcharts/04-alur-peserta-ujian.png)

<details>
<summary>Lihat sumber Mermaid</summary>

```mermaid
flowchart TD
    Home(["Beranda (/)"]) --> InputCode["Masukkan Kode Ruang"]
    InputCode --> CheckExam{"Paket Ada & Status PUBLISHED?"}
    CheckExam -- "Tidak" --> ErrCode["Tampilkan Pesan Tidak Ditemukan / Ditutup"] --> InputCode
    CheckExam -- "Ya" --> Lobby["Lobby Identitas (/ujian/[code])"]

    Lobby --> CheckLocal{"Ada Sesi Tersimpan di localStorage?"}
    CheckLocal -- "Ya" --> OfferResume["Tampilkan Tombol Lanjutkan Sesi"]
    CheckLocal -- "Tidak" --> FillForm["Isi Nama Lengkap & No. Peserta / Kelas"]

    OfferResume --> StartAPI["POST /api/exams/[code]/start"]
    FillForm --> StartAPI

    StartAPI --> ModeRule{"Validasi Mode & Waktu Server"}
    ModeRule -- "EXAM & Sudah Submit" --> BlockExam["Tolak (409: Mode Ujian 1x Kirim)"]
    ModeRule -- "Waktu Sesi Habis" --> Expired["Tolak (410: Sesi Kedaluwarsa)"]
    ModeRule -- "Lolos" --> Sanitize["Kirim Soal Tersanitasi (Tanpa Kunci & Pembahasan) + expiresAt Server"]

    Sanitize --> Runner["Layar Pengerjaan Ujian"]

    subgraph ExamSession["Selama Ujian Berlangsung"]
        Interact["Jawab PG Tunggal / PG Kompleks / Benar-Salah, Tandai Ragu-ragu, Zoom Gambar"]
        AutoSave["Auto-Save Jawaban & Urutan Soal ke localStorage"]
        TabWatch["Pantau Pindah Tab (visibilitychange -> tabSwitchCount)"]
        TimerTick["Countdown Sinkron Waktu Server"]
    end

    Runner --> ExamSession
    ExamSession --> FinishTrigger{"Pemicu Pengumpulan"}
    FinishTrigger -- "Klik Selesai & Konfirmasi" --> SubmitAPI["POST /api/exams/[code]/submit"]
    FinishTrigger -- "Timer Mencapai 00:00" --> SubmitAPI

    SubmitAPI --> ServerCheck{"Status PUBLISHED & Dalam Batas Waktu (+2 mnt grace)?"}
    ServerCheck -- "Tidak" --> ErrSubmit["Tolak Submit (403)"]
    ServerCheck -- "Ya (Idempoten)" --> Grade["gradeExamAttempt() di Server + Simpan Skor Atomik ke DB"]

    Grade --> ClearLocal["Hapus Sesi localStorage"]
    ClearLocal --> ResultView["Halaman Hasil: Skor, Status Lulus KKM & Analisis Topik"]
    ResultView --> ShowDisc{"showDiscussion Aktif?"}
    ShowDisc -- "Ya" --> Review["Tampilkan Kunci, Pilihanmu & Pembahasan (Filter Semua/Salah/Benar)"]
    ShowDisc -- "Tidak" --> Locked["Kunci & Pembahasan Dikunci Pengajar"]
```

</details>

---

## 5. Relasi Data Utama (Entity Relationship Diagram)

```mermaid
erDiagram
    User ||--o{ Exam : "membuat"
    User ||--o{ ImportJob : "mengunggah"
    Exam ||--o{ Question : "memiliki"
    Exam ||--o{ Attempt : "dikerjakan_dalam"
    ImportJob ||--o{ ImportChunk : "dibagi_menjadi"

    User {
        string id PK
        string email UK
        string name
    }

    Exam {
        string id PK
        string code UK
        string title
        string mode "PRACTICE | EXAM"
        string status "DRAFT | PUBLISHED | CLOSED"
        int durationMinutes
        int passingGrade
    }

    Question {
        string id PK
        int order
        string questionType "SINGLE_CHOICE | MULTIPLE_CHOICE | TRUE_FALSE"
        string optionsJson
        int answerIndex
        string answerKeyJson
        string imagesJson
    }

    Attempt {
        string id PK
        string studentName
        string participantNo
        string answersJson
        int score
        int tabSwitchCount
        datetime startedAt
        datetime submittedAt
    }

    ImportJob {
        string id PK
        string status "PENDING | EXTRACTING_KEY | PROCESSING | COMPLETED | PARTIAL_FAILED | FAILED"
        int totalPages
        int totalChunks
        string answerKeyText "AnswerKeyEnvelope JSON"
    }

    ImportChunk {
        string id PK
        int chunkIndex
        int startPage
        int endPage
        string status "PENDING | PROCESSING | COMPLETED | FAILED"
        string resultJson
    }
```
