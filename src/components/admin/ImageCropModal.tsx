"use client";

import { useRef, useState } from "react";
import ReactCrop, { type Crop, type PixelCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";

interface Props {
  hint?: string;
  pageImages?: string[];
  initialPage?: number; // 1-based
  initialBox?: number[]; // [ymin, xmin, ymax, xmax] skala 0-1000
  onClose: () => void;
  onUploaded: (url: string) => void;
}

export default function ImageCropModal({
  hint,
  pageImages = [],
  initialPage = 0,
  initialBox = [],
  onClose,
  onUploaded,
}: Props) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const initialIdx =
    initialPage >= 1 && initialPage <= pageImages.length ? initialPage - 1 : 0;

  const [selectedPageIdx, setSelectedPageIdx] = useState<number>(initialIdx);
  const [imgSrc, setImgSrc] = useState<string>(
    pageImages.length > 0 ? pageImages[initialIdx] : ""
  );
  const [usingInitialBox, setUsingInitialBox] = useState<boolean>(
    pageImages.length > 0 && initialBox.length === 4
  );
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop>();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  function handleSelectFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setUsingInitialBox(false);
    setCrop(undefined);
    setCompletedCrop(undefined);

    const reader = new FileReader();
    reader.onload = () => setImgSrc(String(reader.result || ""));
    reader.readAsDataURL(file);
  }

  function handleSwitchPage(nextIdx: number) {
    setSelectedPageIdx(nextIdx);
    setImgSrc(pageImages[nextIdx] || "");
    setUsingInitialBox(nextIdx === initialIdx && initialBox.length === 4);
    setCrop(undefined);
    setCompletedCrop(undefined);
    setError("");
  }

  function handleImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget;
    if (usingInitialBox && initialBox.length === 4) {
      const [y1, x1, y2, x2] = initialBox;
      if (y2 > y1 && x2 > x1) {
        const pxX = (x1 / 1000) * img.width;
        const pxY = (y1 / 1000) * img.height;
        const pxW = ((x2 - x1) / 1000) * img.width;
        const pxH = ((y2 - y1) / 1000) * img.height;

        const nextPixelCrop: PixelCrop = {
          unit: "px",
          x: pxX,
          y: pxY,
          width: pxW,
          height: pxH,
        };
        setCrop(nextPixelCrop);
        setCompletedCrop(nextPixelCrop);
      }
    }
  }

  async function handleSaveCrop() {
    if (!imgRef.current) return;
    setUploading(true);
    setError("");

    try {
      const image = imgRef.current;
      const scaleX = image.naturalWidth / image.width;
      const scaleY = image.naturalHeight / image.height;

      const srcX = completedCrop?.width ? completedCrop.x * scaleX : 0;
      const srcY = completedCrop?.height ? completedCrop.y * scaleY : 0;
      const srcW = completedCrop?.width
        ? completedCrop.width * scaleX
        : image.naturalWidth;
      const srcH = completedCrop?.height
        ? completedCrop.height * scaleY
        : image.naturalHeight;

      const maxWidth = 1200;
      const ratio = srcW > maxWidth ? maxWidth / srcW : 1;

      const canvas = document.createElement("canvas");
      canvas.width = Math.round(srcW * ratio);
      canvas.height = Math.round(srcH * ratio);

      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas tidak didukung.");
      ctx.drawImage(
        image,
        srcX,
        srcY,
        srcW,
        srcH,
        0,
        0,
        canvas.width,
        canvas.height
      );

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", 0.86)
      );
      if (!blob) throw new Error("Gagal mengonversi gambar ke WebP.");

      const formData = new FormData();
      formData.append(
        "file",
        new File([blob], "crop.webp", { type: "image/webp" })
      );

      const res = await fetch("/api/admin/upload-crop", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload gagal.");

      onUploaded(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi kesalahan.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-slate-900">
              Sesuaikan Potongan Gambar Soal
            </h3>
            {hint && (
              <p className="text-xs text-amber-700 mt-0.5">
                Petunjuk gambar: {hint}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            Tutup
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {pageImages.length > 0 && (
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-slate-600">
                  Halaman Dokumen:
                </label>
                <select
                  value={selectedPageIdx}
                  onChange={(e) => handleSwitchPage(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
                >
                  {pageImages.map((_, i) => (
                    <option key={i} value={i}>
                      Halaman {i + 1}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer">
              Atau pilih file gambar lain dari komputer
              <input
                type="file"
                accept="image/*"
                onChange={handleSelectFile}
                className="hidden"
              />
            </label>
          </div>

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          {imgSrc ? (
            <div className="bg-slate-100 rounded-lg p-3 flex justify-center">
              <ReactCrop
                crop={crop}
                onChange={(c) => setCrop(c)}
                onComplete={(c) => setCompletedCrop(c)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={imgRef}
                  src={imgSrc}
                  alt="Pratinjau halaman lembar soal"
                  onLoad={handleImageLoad}
                  className="max-h-[60vh] object-contain"
                />
              </ReactCrop>
            </div>
          ) : (
            <p className="text-sm text-slate-500 text-center py-10 border-2 border-dashed border-slate-200 rounded-lg">
              Pilih foto lembar soal, lalu seret kursor pada bagian diagram yang
              ingin dipotong.
            </p>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
          <span className="text-xs text-slate-500">
            Geser sudut/tepi kotak biru untuk merapikan area gambar.
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={!imgSrc || uploading}
              onClick={handleSaveCrop}
              className="rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
            >
              {uploading ? "Menyimpan..." : "Simpan Potongan"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}