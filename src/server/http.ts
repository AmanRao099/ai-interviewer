import "server-only";
import { NextResponse } from "next/server";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Fixed public messages; detailed exceptions remain in server logs. */
export function publicRoute<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try { return await handler(...args); }
    catch (error) {
      if (error instanceof HttpError) return NextResponse.json({ ok: false, error: error.message }, {
        status: error.status, headers: { "Cache-Control": "no-store", ...(error.status === 429 ? { "Retry-After": "60" } : {}) },
      });
      console.error("[request] failed", error);
      return NextResponse.json({ ok: false, error: "Unable to process this request. Please try again." }, {
        status: 500, headers: { "Cache-Control": "no-store" },
      });
    }
  };
}

export async function readText(req: Request, maxBytes = 256_000): Promise<string> {
  if (Number(req.headers.get("content-length")) > maxBytes) throw new HttpError(413, "Request is too large");
  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Invalid request");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new HttpError(413, "Request is too large"); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Invalid request");
  } finally { reader.releaseLock(); }
}
export async function readJson(req: Request, maxBytes = 256_000): Promise<unknown> {
  const text = await readText(req, maxBytes);
  try { return JSON.parse(text); } catch { throw new HttpError(400, "Invalid request"); }
}
