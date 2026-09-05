export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateProductionEnv } = await import("./lib/production-env");
    validateProductionEnv(process.env);
    const { serverEnv } = await import("./lib/env");
    serverEnv();
  }
}
