// Prisma 6+ config file. Replaces the deprecated `package.json#prisma` block.
// NOTE: prisma.config.ts disables Prisma's implicit .env loading, so we load it
// explicitly here — without this every CLI command reports a missing DATABASE_URL.
import "dotenv/config";
import path from "node:path";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
  migrations: {
    seed: "tsx prisma/seed.ts",
  },
});
