import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  sqliteWalPromise?: Promise<void>;
};

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export function ensureSqliteWal(): Promise<void> {
  if (!globalForPrisma.sqliteWalPromise) {
    globalForPrisma.sqliteWalPromise = (async () => {
      try {
        await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
        await prisma.$executeRawUnsafe("PRAGMA busy_timeout = 5000;");
      } catch {
        // Abaikan jika bukan SQLite atau saat environment build
      }
    })();
  }
  return globalForPrisma.sqliteWalPromise;
}