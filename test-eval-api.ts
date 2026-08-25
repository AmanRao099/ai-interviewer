import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const session = await prisma.interviewSession.findFirst({
    where: { status: "PROCESSING" }
  });
  
  if (!session) {
    console.log("No processing session found");
    return;
  }
  
  console.log("Evaluating session:", session.id);
  
  const res = await fetch("http://localhost:3000/api/internal/evaluate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer generate-with-openssl-rand-hex-32"
    },
    body: JSON.stringify({ sessionId: session.id })
  });
  
  const text = await res.text();
  console.log("Status:", res.status);
  console.log("Response:", text);
}

main().catch(console.error);
