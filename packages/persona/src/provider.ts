import Anthropic from "@anthropic-ai/sdk";
import { buildPrompt, type ChatCall, type ChatInput, type ChatProvider } from "./prompt";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const MAX_OUTPUT_TOKENS = 1024;
export const TIMEOUT_MS = 20_000;

export type ProviderFailure = "unavailable" | "timeout" | "aborted" | "refused" | "malformed";

export class ProviderError extends Error {
  constructor(readonly failure: ProviderFailure) {
    super(failure);
    this.name = "ProviderError";
  }
}

export type MessagesClient = {
  messages: { create: (body: never, options?: never) => Promise<Anthropic.Message> };
};

const REPLY_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" }, citations: { type: "array", items: { type: "string" } } },
  required: ["text", "citations"],
  additionalProperties: false,
} as const;

/** The model id from PERSONA_MODEL when it is a plain identifier, else the default. */
export function modelFromEnv(env: Record<string, string | undefined>): string {
  const raw = env.PERSONA_MODEL ?? "";
  return /^[a-z0-9][a-z0-9.-]{0,63}$/.test(raw) ? raw : DEFAULT_MODEL;
}

/**
 * Claude through the official SDK. One bounded request: capped output, a 20 second deadline, no
 * SDK retries, and an abort when the caller's signal fires. Every failure leaves as a ProviderError
 * naming only its kind, so neither the key nor any provider detail can reach a response or a log.
 */
export function claudeProvider(options: {
  client: MessagesClient;
  model: string;
  timeoutMs?: number;
}): ChatProvider {
  return {
    async answer(input: ChatInput, call?: ChatCall) {
      const { system, user } = buildPrompt(input);
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs ?? TIMEOUT_MS);
      const relay = () => controller.abort();
      call?.signal?.addEventListener("abort", relay, { once: true });
      if (call?.signal?.aborted) controller.abort();
      try {
        const message = await options.client.messages.create(
          {
            model: options.model,
            max_tokens: MAX_OUTPUT_TOKENS,
            system,
            messages: [{ role: "user", content: user }],
            thinking: { type: "disabled" },
            output_config: { effort: "low", format: { type: "json_schema", schema: REPLY_SCHEMA } },
          } as never,
          { signal: controller.signal, maxRetries: 0 } as never,
        );
        if (message.stop_reason !== "end_turn") {
          throw new ProviderError(message.stop_reason === "refusal" ? "refused" : "malformed");
        }
        const block = message.content.find((b) => b.type === "text");
        return parseReply(block !== undefined && block.type === "text" ? block.text : "");
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (timedOut) throw new ProviderError("timeout");
        if (call?.signal?.aborted) throw new ProviderError("aborted");
        throw new ProviderError("unavailable");
      } finally {
        clearTimeout(timer);
        call?.signal?.removeEventListener("abort", relay);
      }
    },
  };
}

function parseReply(raw: string): { text: string; citations: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderError("malformed");
  }
  const { text, citations } = (parsed ?? {}) as Record<string, unknown>;
  if (
    typeof text !== "string" ||
    !Array.isArray(citations) ||
    !citations.every((c) => typeof c === "string")
  ) {
    throw new ProviderError("malformed");
  }
  return { text, citations: citations as string[] };
}

/** The Claude provider when ANTHROPIC_API_KEY is set, else null so callers answer unavailable. */
export function providerFromEnv(env: Record<string, string | undefined>): ChatProvider | null {
  const apiKey = env.ANTHROPIC_API_KEY ?? "";
  if (apiKey === "") return null;
  const client = new Anthropic({ apiKey, maxRetries: 0 }) as unknown as MessagesClient;
  return claudeProvider({ client, model: modelFromEnv(env) });
}
