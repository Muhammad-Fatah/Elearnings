/**
 * Mengompresi file gambar berukuran besar (> 1.5 MB) di browser sebelum diunggah
 * agar unggahan banyak foto kamera HP tidak menabrak batas 100 MB Cloudflare
 * dan lebih hemat RAM saat diproses di server 2 GB.
 */
export async function compressImageIfNeeded(
  file: File,
  options?: { maxWidth?: number; quality?: number; minBytesToCompress?: number }
): Promise<File> {
  const isImage =
    file.type === "image/jpeg" ||
    file.type === "image/png" ||
    file.type === "image/webp";

  const minBytes = options?.minBytesToCompress ?? 1.5 * 1024 * 1024;
  if (!isImage || file.size <= minBytes) {
    return file;
  }

  const maxWidth = options?.maxWidth ?? 1800;
  const quality = options?.quality ?? 0.85;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }

    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "");
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
