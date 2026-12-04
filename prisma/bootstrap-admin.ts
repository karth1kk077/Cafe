import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";

const details = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
});

async function main() {
  const input = details.safeParse({
    email: process.env.CAFE_ADMIN_EMAIL,
    name: process.env.CAFE_ADMIN_NAME,
    password: readFileSync(0, "utf8").replace(/\r?\n$/, ""),
  });
  if (!input.success) {
    throw new Error("Supply a valid admin email, name, and password of at least 12 characters and at most 72 bytes.");
  }

  const { email, name, password } = input.data;
  const passwordHash = await bcrypt.hash(password, 12);
  const prisma = new PrismaClient();
  try {
    await prisma.$transaction(async (tx) => {
      const admin = await tx.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } });
      if (admin) throw new Error("This database already has an admin account.");
      await tx.user.create({ data: { email, name, passwordHash, role: "ADMIN" } });
    }, { isolationLevel: "Serializable" });
    console.log(`Created first admin: ${email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Could not create the first admin.");
  process.exitCode = 1;
});
