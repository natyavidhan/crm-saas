import { unstable_rethrow } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { AppError, ValidationError } from "@/server/errors";
import type { Ctx } from "@/server/context";

export { parseInput } from "@/server/validation";

export type ActionResult<T = undefined> =
  | { ok: true; data: T; message?: string }
  | { ok: false; error: string; code?: string; fieldErrors?: Record<string, string[]> };

export function toActionError(error: unknown): ActionResult<never> {
  if (error instanceof ValidationError) {
    return { ok: false, error: error.message, code: error.code, fieldErrors: error.fieldErrors };
  }
  if (error instanceof AppError) {
    return { ok: false, error: error.message, code: error.code };
  }
  const ref = Math.random().toString(36).slice(2, 10);
  console.error(`[action] unexpected error (ref ${ref}):`, error);
  return { ok: false, error: `Something went wrong (ref ${ref}). Please try again.`, code: "INTERNAL" };
}

/**
 * Wraps a server action: resolves the authenticated tenant context, runs the handler and maps
 * errors to a serialisable result. Next.js redirects/notFound are re-thrown untouched.
 */
export async function withCtx<T>(handler: (ctx: Ctx) => Promise<T>, message?: string): Promise<ActionResult<T>> {
  try {
    const ctx = await requireCtx();
    const data = await handler(ctx);
    return { ok: true, data, message };
  } catch (error) {
    unstable_rethrow(error);
    return toActionError(error);
  }
}

/** Same as withCtx but for actions that do not require a tenant session (auth pages). */
export async function publicAction<T>(handler: () => Promise<T>, message?: string): Promise<ActionResult<T>> {
  try {
    const data = await handler();
    return { ok: true, data, message };
  } catch (error) {
    unstable_rethrow(error);
    return toActionError(error);
  }
}
