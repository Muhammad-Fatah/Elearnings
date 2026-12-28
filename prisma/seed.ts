import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash("admin12345", 10);

  await prisma.user.upsert({
    where: { email: "admin@cbt.local" },
    update: {},
    create: {
      email: "admin@cbt.local",
      name: "Admin CBT",
      role: "ADMIN",
      isActive: true,
      passwordHash,
    },
  });

  console.log("Seed admin berhasil: admin@cbt.local / admin12345");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());