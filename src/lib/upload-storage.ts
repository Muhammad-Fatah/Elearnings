import { mkdir, readdir, rm, stat, unlink, writeFile } from "fs/promises";
import path from "path";
import crypto from "crypto";

export const UPLOAD_DIR = path.join(process.cwd(), "uploads");
export const JOBS_UPLOAD_DIR = path.join(UPLOAD_DIR, "jobs");
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 jam
let lastCleanupAt = 0;

export async function ensureUploadDir(): Promise<string> {
  await mkdir(UPLOAD_DIR, { recursive: true });
  return UPLOAD_DIR;
}

export async function ensureJobDir(jobId: string): Promise<string> {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.join(JOBS_UPLOAD_DIR, safeId);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function removeJobDir(jobId: string): Promise<void> {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return;
  try {
    await rm(path.join(JOBS_UPLOAD_DIR, safeId), {
      recursive: true,
      force: true,
    });
  } catch {
    // Abaikan jika sudah terhapus
  }
}

export async function saveUploadBuffer(
  buffer: Buffer,
  options: { prefix: string; ext?: string; isTemp?: boolean }
): Promise<{ filename: string; url: string }> {
  await ensureUploadDir();
  const ext = options.ext ?? "webp";
  const tempTag = options.isTemp ? "tmp-" : "";
  const safePrefix = options.prefix.replace(/[^a-z0-9_-]/gi, "");
  const filename = `${tempTag}${safePrefix}-${Date.now()}-${crypto
    .randomBytes(5)
    .toString("hex")}.${ext}`;

  await writeFile(path.join(UPLOAD_DIR, filename), buffer);
  return { filename, url: `/api/uploads/${filename}` };
}

export async function cleanupOldTempUploads(): Promise<number> {
  const now = Date.now();
  if (now - lastCleanupAt < 15 * 60 * 1000) return 0;
  lastCleanupAt = now;

  let deleted = 0;
  try {
    await ensureUploadDir();
    const files = await readdir(UPLOAD_DIR);
    for (const file of files) {
      if (!file.startsWith("tmp-")) continue;
      const fullPath = path.join(UPLOAD_DIR, file);
      try {
        const info = await stat(fullPath);
        if (now - info.mtimeMs > TEMP_MAX_AGE_MS) {
          await unlink(fullPath);
          deleted++;
        }
      } catch {
        // Abaikan jika file sudah terhapus
      }
    }

    // Bersihkan folder job mentah yang tertinggal > 24 jam
    try {
      const jobDirs = await readdir(JOBS_UPLOAD_DIR);
      for (const dirName of jobDirs) {
        const dirPath = path.join(JOBS_UPLOAD_DIR, dirName);
        try {
          const info = await stat(dirPath);
          if (now - info.mtimeMs > TEMP_MAX_AGE_MS) {
            await rm(dirPath, { recursive: true, force: true });
            deleted++;
          }
        } catch {
          // Abaikan
        }
      }
    } catch {
      // Direktori jobs belum ada
    }
  } catch {
    // Abaikan error direktori
  }
  return deleted;
}
