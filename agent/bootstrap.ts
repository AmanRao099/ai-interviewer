import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { validateAgentEnv } from "./env.js";

// Static ESM dependencies run before module bodies. Import the worker only
// after environment files load. Existing process variables retain precedence.
loadEnv({ path: fileURLToPath(new URL("../.env.local", import.meta.url)) });
loadEnv({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

validateAgentEnv(process.env);
await import("./worker.js");
