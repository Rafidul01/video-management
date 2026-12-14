import 'dotenv/config';
import { PrismaClient, SheetCode } from '@prisma/client';

const prisma = new PrismaClient();

const DEFAULT_SHEETS: Array<{ code: SheetCode; name: string; dailyQuota: number }> = [
  { code: SheetCode.B1, name: 'Board B1', dailyQuota: 20 },
  { code: SheetCode.B2, name: 'Board B2', dailyQuota: 20 },
  { code: SheetCode.B3, name: 'Board B3', dailyQuota: 10 },
];

async function main() {
  for (const sheet of DEFAULT_SHEETS) {
    await prisma.sheet.upsert({
      where: { code: sheet.code },
      update: {
        name: sheet.name,
        dailyQuota: sheet.dailyQuota,
      },
      create: sheet,
    });
  }

  console.log('Seeded sheets B1 (20/day), B2 (20/day), B3 (10/day).');
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
