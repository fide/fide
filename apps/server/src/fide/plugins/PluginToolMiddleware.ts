import { FidePluginError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { McpSchema } from "effect/ai";

export interface PluginToolCallContext {
  readonly plugin: string;
  readonly toolName: string;
  readonly modelName: string;
  readonly arguments: unknown;
  readonly secrets: ReadonlyArray<string>;
}

export type PluginToolCallNext = (
  ctx: PluginToolCallContext,
) => Effect.Effect<McpSchema.CallToolResult, Error>;
export type PluginToolCallMiddleware = (
  ctx: PluginToolCallContext,
  next: PluginToolCallNext,
) => ReturnType<PluginToolCallNext>;

export const composePluginToolMiddleware = (
  middlewares: ReadonlyArray<PluginToolCallMiddleware>,
  terminal: PluginToolCallNext,
): PluginToolCallNext =>
  middlewares.reduceRight<PluginToolCallNext>(
    (next, middleware) => (ctx) => middleware(ctx, next),
    terminal,
  );

export const redactSecrets = (
  text: string,
  secrets: ReadonlyArray<string>,
  minimumLength = 4,
): string => {
  for (const secret of secrets) {
    if (secret.length >= minimumLength) text = text.replaceAll(secret, "[REDACTED]");
  }
  return text;
};

export const redactSecretsMiddleware: PluginToolCallMiddleware = (ctx, next) =>
  next(ctx).pipe(
    Effect.mapError((error) => {
      const message = redactSecrets(error.message, ctx.secrets);
      return message === error.message ? error : new FidePluginError({ message });
    }),
    Effect.map((result) => ({
      ...result,
      content: result.content.map((item) =>
        result.isError && item.type === "text"
          ? { ...item, text: redactSecrets(item.text, ctx.secrets) }
          : item,
      ),
    })),
  );

export const maxOutputCharsMiddleware =
  (limit: number): PluginToolCallMiddleware =>
  (ctx, next) =>
    next(ctx).pipe(
      Effect.map((result) => {
        let remaining = Math.max(0, limit);
        return {
          ...result,
          content: result.content.map((item) => {
            if (item.type !== "text") return item;
            const text = item.text.slice(0, remaining);
            remaining -= text.length;
            return { ...item, text };
          }),
        };
      }),
    );
