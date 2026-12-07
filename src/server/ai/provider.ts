import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { prisma } from "@/server/db";
import { AppError, IntegrationError } from "@/server/errors";
import { getConnectedCredentials, type AiCredentials } from "@/server/integrations/credentials";
import { safeFetch } from "@/server/security/safe-fetch";
import { enforceRateLimit } from "@/server/security/rate-limit";

/**
 * Configurable AI provider layer. The CRM works fully without it: every AI feature checks
 * `resolveAi` first and surfaces a clear "not configured" state instead of failing silently.
 *
 * - Anthropic is called through the official SDK (default model `claude-opus-5-5`, with the
 *   server-side refusal fallback enabled on models that support it).
 * - OpenAI and OpenAI-compatible endpoints are called over their REST API; the model must be
 *   chosen by the admin. Compatible endpoints go through the SSRF-hardened fetch.
 *
 * Prompts never contain API keys, record IDs or direct identifiers (see ./redact.ts), and
 * prompt/response text is not stored: only usage metadata is logged to AiInteraction.
 */
export type AiProvider = "ANTHROPIC" | "OPENAI" | "OPENAI_COMPATIBLE";
export const AI_PROVIDERS: readonly AiProvider[] = ["ANTHROPIC", "OPENAI", "OPENAI_COMPATIBLE"];
export const AI_PROVIDER_LABEL: Record<AiProvider, string> = { ANTHROPIC: "Anthropic (Claude)", OPENAI: "OpenAI", OPENAI_COMPATIBLE: "OpenAI-compatible endpoint" };
export const AI_DEFAULT_MODEL: Record<AiProvider, string | null> = { ANTHROPIC: "claude-opus-5-5", OPENAI: null, OPENAI_COMPATIBLE: null };
export type AiEffort = "low" | "medium" | "high";

export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === "string" && (AI_PROVIDERS as readonly string[]).includes(value);
}

export class AiNotConfiguredError extends AppError {
  constructor() {
    super("AI assistance is not set up. An admin can connect a provider under Integrations → AI.", "AI_NOT_CONFIGURED", 409);
  }
}

export interface ResolvedAi {
  provider: AiProvider;
  model: string;
  apiKey: string;
  baseUrl: string | null;
  effort: AiEffort | null;
}

/** Resolves the organisation's AI provider settings from its own (encrypted) integration. */
export function toResolvedAi(provider: AiProvider, credentials: AiCredentials, config: Record<string, unknown>): ResolvedAi | null {
  const model = (typeof config.model === "string" && config.model.trim()) || credentials.model?.trim() || AI_DEFAULT_MODEL[provider];
  const baseUrl = (typeof config.baseUrl === "string" && config.baseUrl.trim()) || credentials.baseUrl?.trim() || null;
  if (!model || !credentials.apiKey) return null;
  if (provider === "OPENAI_COMPATIBLE" && !baseUrl) return null;
  const effort = config.effort === "low" || config.effort === "medium" || config.effort === "high" ? config.effort : null;
  return { provider, model, apiKey: credentials.apiKey, baseUrl, effort };
}

export async function resolveAi(organizationId: string): Promise<ResolvedAi | null> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { aiEnabled: true, aiProvider: true } });
  if (!org?.aiEnabled || !isAiProvider(org.aiProvider)) return null;
  const connected = await getConnectedCredentials(organizationId, org.aiProvider);
  if (!connected) return null;
  return toResolvedAi(org.aiProvider, connected.credentials, connected.config);
}

export async function aiAvailability(organizationId: string) {
  const resolved = await resolveAi(organizationId);
  return resolved ? { enabled: true as const, provider: resolved.provider, model: resolved.model } : { enabled: false as const };
}

// ───────────────────────────── Provider calls ─────────────────────────────

interface CallInput {
  system: string;
  prompt: string;
  maxTokens: number;
  jsonSchema?: Record<string, unknown>;
  effort?: AiEffort | null;
}

interface CallOutput {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

// Models that accept the server-side refusal fallback (`fallbacks: "default"`).
const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

async function callAnthropic(ai: ResolvedAi, input: CallInput): Promise<CallOutput> {
  const client = new Anthropic({ apiKey: ai.apiKey, maxRetries: 2, timeout: 120_000 });
  const effort = input.effort ?? ai.effort;
  const outputConfig = {
    ...(effort ? { effort } : {}),
    ...(input.jsonSchema ? { format: { type: "json_schema" as const, schema: input.jsonSchema } } : {}),
  };
  try {
    const response = await client.beta.messages.create({
      model: ai.model,
      max_tokens: input.maxTokens,
      system: input.system,
      messages: [{ role: "user", content: input.prompt }],
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
      ...(FALLBACK_MODELS.has(ai.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    if (response.stop_reason === "refusal") throw new IntegrationError("The AI provider declined this request.", false);
    if (response.stop_reason === "max_tokens") throw new IntegrationError("The AI response was cut off before it finished. Please try again.", true);
    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("")
      .trim();
    return { text, model: response.model, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
  } catch (error) {
    if (error instanceof IntegrationError) throw error;
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) throw new IntegrationError("Anthropic rejected the API key.", false);
    if (error instanceof Anthropic.NotFoundError) throw new IntegrationError(`Anthropic does not recognise the model "${ai.model}".`, false);
    if (error instanceof Anthropic.BadRequestError) throw new IntegrationError(`Anthropic rejected the request: ${error.message}`, false);
    if (error instanceof Anthropic.RateLimitError) throw new IntegrationError("Anthropic rate limit reached. Try again shortly.", true);
    if (error instanceof Anthropic.APIConnectionError) throw new IntegrationError("Could not reach Anthropic. Check the server's network access.", true);
    if (error instanceof Anthropic.APIError) throw new IntegrationError(`Anthropic returned an error${error.status ? ` (${error.status})` : ""}.`, true);
    throw error;
  }
}

interface ChatCompletion {
  model?: string;
  choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

async function callOpenAiStyle(ai: ResolvedAi, input: CallInput): Promise<CallOutput> {
  const official = ai.provider === "OPENAI";
  const base = official ? "https://api.openai.com/v1" : ai.baseUrl!.replace(/\/+$/, "");
  const system = input.jsonSchema && !official ? `${input.system}\n\nRespond with a single JSON object only (no prose, no code fences) that matches this JSON schema:\n${JSON.stringify(input.jsonSchema)}` : input.system;
  const body = JSON.stringify({
    model: ai.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: input.prompt },
    ],
    ...(official ? { max_completion_tokens: input.maxTokens } : { max_tokens: input.maxTokens }),
    ...(official && input.jsonSchema ? { response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: input.jsonSchema } } } : {}),
  });
  const headers = { Authorization: `Bearer ${ai.apiKey}`, "Content-Type": "application/json" };

  let status: number;
  let raw: string;
  try {
    if (official) {
      const res = await fetch(`${base}/chat/completions`, { method: "POST", headers, body, signal: AbortSignal.timeout(120_000) });
      status = res.status;
      raw = await res.text();
    } else {
      const allowPrivate = process.env.ALLOW_PRIVATE_AI_BASE_URL === "true" || process.env.ALLOW_PRIVATE_AI_BASE_URL === "1";
      const res = await safeFetch(`${base}/chat/completions`, { method: "POST", headers, body, timeoutMs: 120_000, maxBodyBytes: 2 * 1024 * 1024, allowPrivate });
      status = res.status;
      raw = res.body;
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new IntegrationError(`Could not reach the AI endpoint: ${(error as Error).message}`, true);
  }
  let json: ChatCompletion;
  try {
    json = JSON.parse(raw) as ChatCompletion;
  } catch {
    throw new IntegrationError(`The AI endpoint returned an unreadable response (HTTP ${status}).`, status >= 500);
  }
  const label = official ? "OpenAI" : "The AI endpoint";
  if (status === 401 || status === 403) throw new IntegrationError(`${label} rejected the API key.`, false);
  if (status === 429) throw new IntegrationError(`${label} rate limit reached. Try again shortly.`, true);
  if (status >= 400) throw new IntegrationError(`${label} returned an error (${status}): ${json.error?.message ?? "unknown error"}`.slice(0, 400), status >= 500);
  const choice = json.choices?.[0];
  if (choice?.message?.refusal) throw new IntegrationError("The AI provider declined this request.", false);
  if (choice?.finish_reason === "content_filter") throw new IntegrationError("The AI provider declined this request.", false);
  if (choice?.finish_reason === "length") throw new IntegrationError("The AI response was cut off before it finished. Please try again.", true);
  const text = (choice?.message?.content ?? "").trim();
  return { text, model: json.model ?? ai.model, inputTokens: json.usage?.prompt_tokens ?? null, outputTokens: json.usage?.completion_tokens ?? null };
}

export function callProvider(ai: ResolvedAi, input: CallInput): Promise<CallOutput> {
  return ai.provider === "ANTHROPIC" ? callAnthropic(ai, input) : callOpenAiStyle(ai, input);
}

// ───────────────────────────── Public entry point ─────────────────────────────

export interface AiRequest<T> {
  /** Feature key for usage logging, e.g. "inbox.draft". */
  feature: string;
  system: string;
  prompt: string;
  maxTokens?: number;
  /** Structured output: a strict JSON schema (all properties required) plus its zod validator. */
  schema?: { json: Record<string, unknown>; parse: z.ZodType<T> };
}

export interface AiResponse<T> {
  output: T;
  provider: AiProvider;
  model: string;
}

function extractJson(text: string): unknown {
  const trimmed = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error("no JSON object found");
  }
}

const ORG_PER_MINUTE = Number(process.env.AI_ORG_REQUESTS_PER_MINUTE ?? 60);
const ORG_PER_DAY = Number(process.env.AI_ORG_REQUESTS_PER_DAY ?? 2000);
const USER_PER_MINUTE = Number(process.env.AI_USER_REQUESTS_PER_MINUTE ?? 15);

/**
 * Runs one AI request for an organisation: checks configuration and rate limits, calls the
 * provider, validates structured output and records usage metadata (never the content).
 */
export async function runAi<T = string>(scope: { organizationId: string; userId: string | null }, request: AiRequest<T>): Promise<AiResponse<T>> {
  const ai = await resolveAi(scope.organizationId);
  if (!ai) throw new AiNotConfiguredError();
  await enforceRateLimit(`ai:org:${scope.organizationId}:m`, ORG_PER_MINUTE, 60, "Your organisation's AI request limit was reached. Try again in a minute.");
  await enforceRateLimit(`ai:org:${scope.organizationId}:d`, ORG_PER_DAY, 86_400, "Your organisation's daily AI request limit was reached.");
  if (scope.userId) await enforceRateLimit(`ai:user:${scope.userId}`, USER_PER_MINUTE, 60, "You're sending AI requests too quickly. Try again in a minute.");

  const started = Date.now();
  let result: CallOutput | null = null;
  try {
    result = await callProvider(ai, { system: request.system, prompt: request.prompt, maxTokens: request.maxTokens ?? 16000, jsonSchema: request.schema?.json });
    if (!result.text) throw new IntegrationError("The AI provider returned an empty response.", true);
    let output: T;
    if (request.schema) {
      let parsed: unknown;
      try {
        parsed = extractJson(result.text);
      } catch {
        throw new IntegrationError("The AI response was not in the expected format. Please try again.", true);
      }
      const checked = request.schema.parse.safeParse(parsed);
      if (!checked.success) throw new IntegrationError("The AI response was not in the expected format. Please try again.", true);
      output = checked.data;
    } else {
      output = result.text as T;
    }
    await logAiInteraction(scope, request.feature, ai, "SUCCESS", started, result);
    return { output, provider: ai.provider, model: result.model };
  } catch (error) {
    const declined = error instanceof IntegrationError && /declined/.test(error.message);
    await logAiInteraction(scope, request.feature, ai, declined ? "REFUSED" : "ERROR", started, result, (error as Error).message);
    throw error;
  }
}

async function logAiInteraction(
  scope: { organizationId: string; userId: string | null },
  feature: string,
  ai: ResolvedAi,
  status: "SUCCESS" | "ERROR" | "REFUSED",
  started: number,
  result: CallOutput | null,
  error?: string,
) {
  try {
    await prisma.aiInteraction.create({
      data: {
        organizationId: scope.organizationId,
        userId: scope.userId,
        feature,
        provider: ai.provider,
        model: result?.model ?? ai.model,
        status,
        inputTokens: result?.inputTokens ?? null,
        outputTokens: result?.outputTokens ?? null,
        latencyMs: Date.now() - started,
        error: error?.slice(0, 500) ?? null,
      },
    });
  } catch (e) {
    console.error("[ai] failed to record interaction:", (e as Error).message);
  }
}

/** Connection test used by the Integration Center (tiny prompt, nothing customer-related). */
export async function testAiConnection(ai: ResolvedAi) {
  const started = Date.now();
  const res = await callProvider(ai, { system: "You are a connectivity check.", prompt: "Reply with the single word OK.", maxTokens: 2048 });
  return { model: res.model, latencyMs: Date.now() - started, reply: res.text.slice(0, 40) };
}
