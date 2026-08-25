import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  const counts = await prisma.interviewSession.groupBy({
    by: ["status"],
    _count: true,
  });
  console.log("Counts:", JSON.stringify(counts, null, 2));
}
main().catch(console.error);
