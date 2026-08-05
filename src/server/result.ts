/**
 * Server actions return a discriminated result instead of throwing, so client
 * components can render a field-level error without an error boundary.
 * Genuine bugs still throw.
 */
export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export function actionOk<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

export function actionError<T = never>(error: string): ActionResult<T> {
  return { ok: false, error };
}
