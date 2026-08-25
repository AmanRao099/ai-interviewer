import { PrismaClient } from "@prisma/client";
import { evaluateSession } from "./src/lib/ai/evaluate";

const prisma = new PrismaClient();

async function main() {
  const session = await prisma.interviewSession.findFirst({
    where: { status: "PROCESSING" },
    include: { report: true }
  });
  
  if (!session) {
    console.log("No processing session found");
    return;
  }
  
  console.log("Evaluating session:", session.id);
  
  try {
    const outcome = await evaluateSession({ sessionId: session.id });
    console.log("Outcome:", outcome);
  } catch (error) {
    console.error("Failed:", error);
  }
}

main().catch(console.error);
