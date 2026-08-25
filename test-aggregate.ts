import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  const avg = await prisma.evaluationReport.aggregate({
    where: { status: "READY" },
    _avg: { overallScore: true },
  });
  console.log("Avg:", JSON.stringify(avg, null, 2));
}
main().catch(console.error);
