import { spawn } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import EmbeddedPostgres from "embedded-postgres";

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: "inherit", env, windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Check exited ${code}`)));
  });
}

let database;
let testSchema;
let testUrl;
try {
  let url = process.env.TEST_DATABASE_URL;
  if (url) {
    // Opt-in dedicated test database only. Never use the application's DATABASE_URL.
    const parsed = new URL(url);
    if (!/^\/[a-zA-Z0-9_]+_test$/.test(parsed.pathname)) throw new Error("TEST_DATABASE_URL database name must end in _test");
    testSchema = `interviewer_test_${randomUUID().replaceAll("-", "")}`;
    parsed.searchParams.set("schema", testSchema);
    url = parsed.toString();
    testUrl = url;
  } else {
    const listener = createServer();
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const port = listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    const databaseDir = await mkdtemp(join(tmpdir(), "ai-interviewer-pg-test-"));
    database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "test-only",
      persistent: false, initdbFlags: ["--locale=C", "--encoding=UTF8"],
      // Exercise timestamp/lease comparisons on a non-UTC database too.
      postgresFlags: ["-h", "127.0.0.1", "-c", "timezone=Asia/Kolkata"], onLog: () => {}, onError: () => {} });
    await database.initialise();
    await database.start();
    await database.createDatabase("ai_interviewer_test");
    url = `postgresql://postgres:test-only@127.0.0.1:${port}/ai_interviewer_test`;
  }
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: url, DIRECT_URL: url };
  await run(["node_modules/prisma/build/index.js", "generate"], env);
  await run(["node_modules/prisma/build/index.js", "migrate", "deploy"], env);
  const files = (await readdir("tests")).filter((f) => f.endsWith(".test.ts")).map((f) => `tests/${f}`);
  await run(["--import", "./tests/setup.mjs", "--import", "tsx", "--test", ...files], env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (testSchema && testUrl) {
    // Drop only the unique schema this invocation created in the explicit test DB.
    if (!/^interviewer_test_[a-f0-9]{32}$/.test(testSchema)) throw new Error("Invalid test cleanup target");
    const { PrismaClient } = await import("@prisma/client");
    const cleanup = new PrismaClient({ datasourceUrl: testUrl });
    try { await cleanup.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`); }
    catch { console.error("Test schema cleanup failed"); process.exitCode = 1; }
    finally { await cleanup.$disconnect(); }
  }
  if (database) await database.stop();
}
// embedded-postgres installs an exit hook: explicitly propagate failed checks.
process.exit(process.exitCode ?? 0);
