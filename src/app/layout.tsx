import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://elearnings.muhammadfatah.my.id"),
  title: {
    default: "Elearnings",
    template: "%s | Elearnings",
  },
  description:
    "Platform ujian dan evaluasi belajar daring berbasis Computer-Based Test (CBT).",
  openGraph: {
    title: "Elearnings",
    description:
      "Masuk ke ruang ujian daring menggunakan kode ruang dari pengajar.",
    siteName: "Elearnings",
    locale: "id_ID",
    type: "website",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
