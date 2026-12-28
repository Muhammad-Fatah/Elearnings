import { z } from "zod";

export const passwordPolicySchema = z
  .string()
  .min(8, "Kata sandi minimal 8 karakter.")
  .max(128, "Kata sandi maksimal 128 karakter.")
  .regex(/[A-Za-z]/, "Kata sandi harus mengandung minimal 1 huruf.")
  .regex(/[0-9]/, "Kata sandi harus mengandung minimal 1 angka.");

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Format alamat email tidak valid.")
  .max(120, "Alamat email terlalu panjang.");

export const nameSchema = z
  .string()
  .trim()
  .min(2, "Nama minimal 2 karakter.")
  .max(80, "Nama maksimal 80 karakter.");

export const userRoleSchema = z.enum(["ADMIN", "TEACHER"]);

export function getPasswordStrength(password: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
} {
  if (!password) return { score: 0, label: "" };
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password)) score += 1;
  else if (/[0-9]/.test(password) && /[A-Za-z]/.test(password) && score < 2) {
    score = 2;
  }

  const clamped = Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
  const labels: Record<1 | 2 | 3 | 4, string> = {
    1: "Lemah",
    2: "Cukup",
    3: "Kuat",
    4: "Sangat Kuat",
  };
  return { score: clamped, label: labels[clamped] };
}
