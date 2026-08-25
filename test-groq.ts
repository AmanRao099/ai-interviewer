import { generateObject } from "ai";
import { createGroq } from "@ai-sdk/groq";
import { z } from "zod";

const groq = createGroq({
  apiKey: process.env.GROQ_API_KEY,
});

async function main() {
  try {
    const result = await generateObject({
      model: groq("llama-3.3-70b-versatile"),
      schema: z.object({
        test: z.string(),
      }),
      system: "You are a helpful assistant.",
      prompt: "Say hello",
    });
    console.log(result.object);
  } catch (error) {
    console.error("Error with primary:", error);
  }
}
main();
