import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";

const prisma = new PrismaClient();

async function main() {
  console.log("Seeding sample café...");

  const passwordHash = await bcrypt.hash("Password123!", 12);

  // Staff accounts
  const admin = await prisma.user.upsert({
    where: { email: "admin@cafe.local" },
    update: {},
    create: {
      email: "admin@cafe.local",
      name: "Ada Admin",
      role: "ADMIN",
      passwordHash,
    },
  });
  const waiter = await prisma.user.upsert({
    where: { email: "waiter@cafe.local" },
    update: {},
    create: {
      email: "waiter@cafe.local",
      name: "Walter Waiter",
      role: "WAITER",
      passwordHash,
    },
  });
  const chef = await prisma.user.upsert({
    where: { email: "chef@cafe.local" },
    update: {},
    create: {
      email: "chef@cafe.local",
      name: "Charlie Chef",
      role: "KITCHEN",
      passwordHash,
    },
  });
  console.log("Users:", admin.email, waiter.email, chef.email);

  // Settings
  await prisma.settings.upsert({
    where: { id: "singleton" },
    update: {},
    create: { id: "singleton", cafeName: "Smart Café", currency: "INR", taxRateBps: 500, serviceChargeBps: 0 },
  });

  // Tables
  const tableNumbers = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
  const tables = [];
  for (const number of tableNumbers) {
    const qrToken =
      randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    const table = await prisma.cafeTable.upsert({
      where: { number },
      update: {},
      create: { number, qrToken, seats: 4 },
    });
    tables.push(table);
  }
  console.log("Tables:", tables.length);

  console.log("Sample QR tokens for tables 1-10:");
  for (const t of tables) {
    console.log(`  Table ${t.number}: /t/${t.qrToken}`);
  }
  console.log("Staff logins (password: Password123!): admin@cafe.local, waiter@cafe.local, chef@cafe.local");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
