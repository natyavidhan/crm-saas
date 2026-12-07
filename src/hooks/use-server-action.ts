"use client";

import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/server/actions/action";

interface RunOptions<T> {
  success?: string | ((data: T) => string | undefined);
  onSuccess?: (data: T) => void;
  onError?: (result: Extract<ActionResult<T>, { ok: false }>) => void;
  /** Suppress the error toast (e.g. when errors are shown inline). */
  silentError?: boolean;
}

/** Runs a server action inside a transition, surfacing errors as toasts and field errors as state. */
export function useServerAction() {
  const [pending, start] = useTransition();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  const run = useCallback(<T,>(fn: () => Promise<ActionResult<T>>, opts: RunOptions<T> = {}) => {
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        setFieldErrors(res.fieldErrors ?? {});
        if (!opts.silentError) toast.error(res.error);
        opts.onError?.(res);
        return;
      }
      setFieldErrors({});
      const msg = typeof opts.success === "function" ? opts.success(res.data) : (opts.success ?? res.message);
      if (msg) toast.success(msg);
      opts.onSuccess?.(res.data);
    });
  }, []);

  return { pending, run, fieldErrors, setFieldErrors };
}
