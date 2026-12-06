import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

import { makeGitAuthorizationHeader } from "./driver.ts";
import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";

describe("gitAuthorizationHeader", () => {
  const token = "ghp_secret";
  const ask = (credentialFor: GitHubAppAccess.GitHubAppAccess["Service"]["credentialFor"]) =>
    Effect.gen(function* () {
      const header = yield* makeGitAuthorizationHeader;
      return yield* Effect.result(header("github.com", "fide/fide"));
    }).pipe(Effect.provide(Layer.mock(GitHubAppAccess.GitHubAppAccess)({ credentialFor })));

  it.effect("sends the repository's credential as a basic header, redacted", () =>
    Effect.gen(function* () {
      const asked: Array<string> = [];
      const result = yield* ask((host, repository) => {
        asked.push(`${host} ${repository}`);
        return Effect.succeed({ token: Redacted.make(token), fingerprint: "f" });
      });
      assert.deepStrictEqual(asked, ["github.com fide/fide"]);
      assert.isTrue(Result.isSuccess(result));
      if (Result.isFailure(result)) return;
      assert.notInclude(String(result.success), "x-access-token");
      assert.strictEqual(
        Redacted.value(result.success),
        `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      );
    }),
  );

  it.effect("reports no sign-in as missing, with the credential's own sign-in advice", () =>
    Effect.gen(function* () {
      for (const error of [
        new GitHubCredentials.GitHubNotSignedInError({ host: "github.com" }),
        new GitHubCredentials.GitHubCliMissingError({ host: "github.com" }),
      ]) {
        const result = yield* ask(() => Effect.fail(error));
        assert.isTrue(Result.isFailure(result));
        if (Result.isSuccess(result)) return;
        assert.strictEqual(result.failure._tag, "SourceControlGitCredentialError");
        assert.strictEqual(result.failure.reason, "missing");
        assert.strictEqual(result.failure.detail, error.message);
      }
    }),
  );

  it.effect("reports a credential that exists but cannot be used as failed", () =>
    Effect.gen(function* () {
      for (const error of [
        new GitHubCredentials.GitHubHostDisabledError({ host: "github.com" }),
        new GitHubCredentials.GitHubCliFailedError({ host: "github.com", cause: "boom" }),
        new GitHubCredentials.GitHubCliTimeoutError({
          host: "github.com",
          timeoutMs: 10_000,
          cause: "slow",
        }),
      ]) {
        const result = yield* ask(() => Effect.fail(error));
        assert.isTrue(Result.isFailure(result));
        if (Result.isSuccess(result)) return;
        assert.strictEqual(result.failure.reason, "failed");
        assert.strictEqual(result.failure.detail, error.message);
      }
    }),
  );
});
