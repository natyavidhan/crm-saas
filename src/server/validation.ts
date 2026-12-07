import type { z } from "zod";
import { ValidationError, zodFieldErrors } from "@/server/errors";

/** Validates input with a zod schema, throwing a ValidationError with field messages. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fieldErrors = zodFieldErrors(result.error.issues);
    const first = result.error.issues[0];
    const label = first?.path.length ? `${first.path.join(".")}: ` : "";
    throw new ValidationError(first ? `${label}${first.message}` : undefined, fieldErrors);
  }
  return result.data;
}
