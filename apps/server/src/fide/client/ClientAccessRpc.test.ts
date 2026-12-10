import { assert, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  WS_METHODS,
  type FideCreateEnvironmentApiKeyInput,
  type OrchestrationProjectShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeClientAccessRpcHandlers } from "./ClientAccessRpc.ts";
import type { ClientAccessStore } from "./ClientAccessStore.ts";
import { makeKeyInput } from "./ClientAccessStore.testkit.ts";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const OPERATOR_DENIAL =
  "Codex is signed in with a personal ChatGPT Pro login. Environment API keys require a usage-billed credential (API key, Amazon Bedrock, or Google Vertex AI). Connect an OpenAI API key, Amazon Bedrock, or Google Vertex AI to use Codex with Environment API keys.";

function harness() {
  const saved: Array<FideCreateEnvironmentApiKeyInput> = [];
  const checked: Array<ProviderInstanceId> = [];
  const store = {
    createKey: (settings: FideCreateEnvironmentApiKeyInput) =>
      Effect.sync(() => {
        saved.push(settings);
        return { key: { id: "key-1" }, secret: "fide_env_secret" };
      }),
    updateKey: (settings: FideCreateEnvironmentApiKeyInput) =>
      Effect.sync(() => {
        saved.push(settings);
        return { id: "key-1" };
      }),
  } as unknown as ClientAccessStore["Service"];
  const handlers = makeClientAccessRpcHandlers(store, {
    activeProjects: Effect.succeed([] as ReadonlyArray<OrchestrationProjectShell>),
    getProviders: Effect.succeed([
      { instanceId: codex, displayName: "Codex" },
      { instanceId: claude, displayName: "Claude" },
    ] as unknown as ReadonlyArray<ServerProvider>),
    commercialDenial: (instanceId) =>
      Effect.sync(() => {
        checked.push(instanceId);
        return instanceId === codex ? OPERATOR_DENIAL : undefined;
      }),
    managedPolicy: undefined,
  });
  return { handlers, saved, checked };
}

it.effect("saves a key without a model override, leaving each project's default to turn time", () =>
  Effect.gen(function* () {
    const h = harness();
    yield* h.handlers[WS_METHODS.fideEnvironmentApiKeyCreate](makeKeyInput({ name: "Bot" }));
    assert.strictEqual(h.saved.length, 1);
    assert.deepEqual(h.checked, []);
  }),
);

it.effect("refuses to save an explicit model override that Environment API keys can't use", () =>
  Effect.gen(function* () {
    const h = harness();
    const ineligible = makeKeyInput({
      name: "Bot",
      modelSelection: { instanceId: codex, model: "gpt-5" },
    });
    const created = yield* h.handlers[WS_METHODS.fideEnvironmentApiKeyCreate](ineligible).pipe(
      Effect.flip,
    );
    assert.strictEqual(created._tag, "FideClientError");
    assert.strictEqual(created.message, OPERATOR_DENIAL);
    const updated = yield* h.handlers[WS_METHODS.fideEnvironmentApiKeyUpdate]({
      keyId: "key-1",
      ...ineligible,
    }).pipe(Effect.flip);
    assert.strictEqual(updated.message, OPERATOR_DENIAL);
    assert.deepEqual(h.saved, []);

    yield* h.handlers[WS_METHODS.fideEnvironmentApiKeyCreate](
      makeKeyInput({ name: "Bot", modelSelection: { instanceId: claude, model: "claude-sonnet" } }),
    );
    assert.strictEqual(h.saved.length, 1);
    assert.deepEqual(h.checked, [codex, codex, claude]);

    // Disabling a key with an ineligible override must still succeed so operators aren't locked out.
    yield* h.handlers[WS_METHODS.fideEnvironmentApiKeyUpdate]({
      keyId: "key-1",
      ...ineligible,
      enabled: false,
    });
    assert.strictEqual(h.saved.length, 2);
  }),
);
