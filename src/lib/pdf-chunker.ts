import { PDFDocument } from "pdf-lib";

export interface PdfChunk {
  file: File;
  startPage: number;
  endPage: number;
  totalPages: number;
  partIndex: number;
  totalParts: number;
}

export async function splitPdfIfNeeded(
  file: File,
  maxPagesPerChunk = 15
): Promise<PdfChunk[]> {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

  if (!isPdf) {
    return [
      {
        file,
        startPage: 1,
        endPage: 1,
        totalPages: 1,
        partIndex: 1,
        totalParts: 1,
      },
    ];
  }

  const arrayBuffer = await file.arrayBuffer();
  const srcDoc = await PDFDocument.load(arrayBuffer, {
    ignoreEncryption: true,
  });
  const totalPages = srcDoc.getPageCount();

  if (totalPages <= maxPagesPerChunk) {
    return [
      {
        file,
        startPage: 1,
        endPage: totalPages,
        totalPages,
        partIndex: 1,
        totalParts: 1,
      },
    ];
  }

  const totalParts = Math.ceil(totalPages / maxPagesPerChunk);
  const baseName = file.name.replace(/\.pdf$/i, "");
  const chunks: PdfChunk[] = [];

  for (let part = 0; part < totalParts; part++) {
    const startIdx = part * maxPagesPerChunk;
    const endIdx = Math.min(startIdx + maxPagesPerChunk, totalPages);
    const pageIndices = Array.from(
      { length: endIdx - startIdx },
      (_, i) => startIdx + i
    );

    const chunkDoc = await PDFDocument.create();
    const copiedPages = await chunkDoc.copyPages(srcDoc, pageIndices);
    copiedPages.forEach((page) => chunkDoc.addPage(page));

    const chunkBytes = await chunkDoc.save();
    const chunkFile = new File(
      [chunkBytes.slice()],
      `${baseName}_bagian${part + 1}_hal${startIdx + 1}-${endIdx}.pdf`,
      { type: "application/pdf" }
    );

    chunks.push({
      file: chunkFile,
      startPage: startIdx + 1,
      endPage: endIdx,
      totalPages,
      partIndex: part + 1,
      totalParts,
    });
  }

  return chunks;
}
