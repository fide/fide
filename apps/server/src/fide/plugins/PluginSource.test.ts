import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
// @effect-diagnostics nodeBuiltinImport:off - Fixture repositories are built with plain synchronous git calls.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  FidePluginsPrepareResult,
  isFidePluginMarketplace,
  ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import { definition as githubDefinition } from "@t3tools/source-control-github/shared/definition";
import {
  SourceControlGitCredentialError,
  type SourceControlDriverInstance,
} from "@t3tools/source-control-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as SourceControlBuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { type PluginError, PluginRecord } from "./PluginRecord.ts";
import { makePluginRpcHandlers, type PluginProjectContext } from "./PluginRpc.ts";
import {
  PluginFetchLimits,
  PluginRemoteUrl,
  PluginSource,
  STAGED_PLUGIN_TTL,
} from "./PluginSource.ts";

const unusedProjectContext = {} as PluginProjectContext;

const encodePrepareResult = Schema.encodeUnknownSync(FidePluginsPrepareResult);
const TOKEN = "ghp_SECRETTOKEN0123456789";
const HEADER = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
const projectA = ProjectId.make("project-a");
const pluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();

const manifest = (name: string, version = "1.0.0") =>
  JSON.stringify({ $schema: pluginSchema, name, version });

const skill = (name: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\n\nBody.\n`;

interface Fixture {
  readonly remotes: string;
  /** The commit `main` pointed to when the repositories were made. */
  readonly mainCommit: string;
  readonly featureCommit: string;
  readonly soloCommit: string;
}

/**
 * `octo/plugins` has several plugin folders, files outside them, a branch with a slash, and a tag.
 * `octo/solo` holds one plugin at its root.
 */
const makeRemotes = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "fide-remotes-" });
  const write = (base: string, file: string, text: string) =>
    fs
      .makeDirectory(path.dirname(path.join(base, file)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(path.join(base, file), text)));
  const publish = (name: string, work: string) => {
    const bare = path.join(root, "octo", `${name}.git`);
    git(root, "init", "--bare", "-b", "main", bare);
    git(bare, "config", "uploadpack.allowFilter", "true");
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
    git(work, "remote", "add", "origin", bare);
    git(work, "push", "--quiet", "origin", "--all");
    git(work, "push", "--quiet", "origin", "--tags");
  };

  const plugins = path.join(root, "work-plugins");
  yield* write(plugins, "README.md", "root file\n");
  yield* write(plugins, "other/file.txt", "other\n");
  yield* write(plugins, "plugins/joke/plugin.json", manifest("joke"));
  yield* write(plugins, "plugins/joke/skills/tell/SKILL.md", skill("tell"));
  yield* write(plugins, "plugins/dice/plugin.json", manifest("dice"));
  yield* write(plugins, "plugins/empty/notes.txt", "no manifest\n");
  yield* write(plugins, "plugins/escape/plugin.json", manifest("escape"));
  yield* write(plugins, "plugins/inner/plugin.json", manifest("inner"));
  yield* write(plugins, "plugins/inner/real.txt", "real\n");
  git(root, "init", "-b", "main", plugins);
  yield* fs.symlink("../../.git/config", path.join(plugins, "plugins/escape/link"));
  yield* fs.symlink("real.txt", path.join(plugins, "plugins/inner/link"));
  git(plugins, "add", "-A");
  git(plugins, "commit", "--quiet", "-m", "first");
  git(plugins, "tag", "-a", "v1", "-m", "version one");
  const mainCommit = git(plugins, "rev-parse", "HEAD");
  git(plugins, "switch", "--quiet", "-c", "feature/x");
  yield* write(plugins, "plugins/joke/plugin.json", manifest("joke", "2.0.0"));
  git(plugins, "commit", "--quiet", "-am", "second");
  const featureCommit = git(plugins, "rev-parse", "HEAD");
  git(plugins, "switch", "--quiet", "main");
  publish("plugins", plugins);

  // The links are in their own repository so that reading `octo/plugins` as a whole stays valid.
  const links = path.join(root, "work-links");
  yield* write(links, "chain/plugin.json", manifest("chain"));
  yield* write(links, "chain/skills/x/notes.txt", "x\n");
  // Where Node's JavaScript realpath, which folds `..` lexically, would wrongly send `SKILL.md`.
  yield* write(links, "chain/secret.txt", "decoy\n");
  yield* write(links, "loop/plugin.json", manifest("loop"));
  git(root, "init", "-b", "main", links);
  // Each link looks like it stays inside the folder when read on its own, but `esc` resolves to
  // the checkout's parent, so `SKILL.md` reaches a file outside it.
  yield* fs.symlink(".", path.join(links, "chain/e"));
  yield* fs.symlink("e/e/e/../../..", path.join(links, "chain/esc"));
  yield* fs.symlink("../../esc/secret.txt", path.join(links, "chain/skills/x/SKILL.md"));
  yield* fs.symlink("b", path.join(links, "loop/a"));
  yield* fs.symlink("a", path.join(links, "loop/b"));
  git(links, "add", "-A");
  git(links, "commit", "--quiet", "-m", "first");
  publish("links", links);

  const solo = path.join(root, "work-solo");
  yield* write(solo, "plugin.json", manifest("solo"));
  yield* write(solo, "skills/hi/SKILL.md", skill("hi"));
  yield* write(
    solo,
    "mcp.json",
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: {
        local: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/server.mjs", "--fast"] },
        hosted: { type: "streamable-http", url: "https://example.com/mcp" },
      },
    }),
  );
  git(root, "init", "-b", "main", solo);
  git(solo, "add", "-A");
  git(solo, "commit", "--quiet", "-m", "first");
  const soloCommit = git(solo, "rev-parse", "HEAD");
  publish("solo", solo);

  return { remotes: root, mainCommit, featureCommit, soloCommit } satisfies Fixture;
});

interface GitCall {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv | undefined;
}

type Credential = Effect.Effect<Redacted.Redacted<string>, SourceControlGitCredentialError>;

const signedIn: Credential = Effect.succeed(Redacted.make(HEADER));

// A fresh service instance over `base`, as after a server restart.
const makeSource = (input: {
  readonly base: string;
  readonly remotes: string;
  readonly credential: Credential;
  readonly calls: Array<GitCall>;
  readonly asked?: Array<string>;
}) =>
  Effect.gen(function* () {
    const instance = {
      gitAuthorizationHeader: (host: string, repository: string) => {
        input.asked?.push(`${host} ${repository}`);
        return input.credential;
      },
    } as unknown as SourceControlDriverInstance;
    // The server's own git, with each call recorded so no test relies on the credential's absence.
    const recordedGit = Layer.effect(
      GitVcsDriver.GitVcsDriver,
      Effect.map(GitVcsDriver.GitVcsDriver, (driver) => ({
        ...driver,
        execute: (call: GitVcsDriver.ExecuteGitInput) => {
          input.calls.push({ args: call.args, env: call.env });
          return driver.execute(call);
        },
      })),
    ).pipe(Layer.provide(Layer.fresh(GitVcsDriver.layer)));
    const context = yield* Layer.build(
      PluginSource.layer.pipe(
        Layer.provideMerge(PluginRecord.layer),
        Layer.provideMerge(recordedGit),
        Layer.provideMerge(
          Layer.succeed(SourceControlBuiltInDrivers.SourceControlDrivers, {
            kinds: [githubDefinition.kind],
            get: (kind) => Effect.succeed(kind === githubDefinition.kind ? instance : null),
            loaded: () => [
              { driver: { kind: githubDefinition.kind, definition: githubDefinition }, instance },
            ],
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(
            PluginRemoteUrl,
            (repository) => `file://${input.remotes}/${repository}.git`,
          ),
        ),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), input.base)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    );
    const config = Context.get(context, ServerConfig.ServerConfig);
    const path = Context.get(context, Path.Path);
    return {
      source: Context.get(context, PluginSource),
      record: Context.get(context, PluginRecord),
      sourcesDir: path.join(config.stateDir, "fide", "plugin-sources"),
    };
  });

const setup = (credential: Credential = signedIn) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const fixture = yield* makeRemotes;
    const base = yield* fs.makeTempDirectoryScoped({ prefix: "fide-plugin-state-" });
    const calls: Array<GitCall> = [];
    const asked: Array<string> = [];
    const service = yield* makeSource({ base, remotes: fixture.remotes, credential, calls, asked });
    const entries = (dir: string) =>
      fs.exists(dir).pipe(
        Effect.flatMap((present) => (present ? fs.readDirectory(dir) : Effect.succeed([]))),
        Effect.map((names) => names.toSorted()),
      );
    return { ...fixture, ...service, base, calls, asked, entries };
  });

// Git reads the host's configuration unless told otherwise, so tests run with none of it.
const hostEnv = (globalConfig = "/dev/null"): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: globalConfig,
  GIT_CONFIG_SYSTEM: "/dev/null",
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) =>
  effect.pipe(
    Effect.provideService(HostProcess.Environment, hostEnv()),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
  );

const missingCredential: Credential = Effect.fail(
  new SourceControlGitCredentialError({
    detail: "No GitHub credential for github.com: run `gh auth login --hostname github.com`.",
    reason: "missing",
  }),
);

const treeUrl = (rest: string) => `https://github.com/octo/plugins/tree/${rest}`;

it.effect("fetches only the plugin folder, pins its commit, and records it on install", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source, record, sourcesDir, mainCommit, entries, calls, asked } = yield* setup();

      const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
      assert.strictEqual(prepared.definition.name, "joke");
      assert.deepStrictEqual(prepared.source, {
        kind: "github",
        repository: "octo/plugins",
        ref: "main",
        commit: mainCommit,
        path: "plugins/joke",
      });
      assert.deepStrictEqual(asked, ["github.com octo/plugins"]);
      assert.deepStrictEqual(yield* record.list(), [], "nothing is recorded before install");

      assert.isTrue("staged" in prepared.install);
      const checkout = path.join(sourcesDir, (prepared.install as { staged: string }).staged);
      assert.deepStrictEqual(yield* entries(checkout), [".git", "plugins"]);
      assert.deepStrictEqual(yield* entries(path.join(checkout, "plugins")), ["joke"]);
      assert.deepStrictEqual(yield* entries(path.join(checkout, "plugins", "joke")), [
        "plugin.json",
        "skills",
      ]);

      const installed = yield* source.withStaged(
        (prepared.install as { staged: string }).staged,
        (staged) =>
          record.install({
            root: staged.root,
            source: staged.source,
            enabledProjectIds: [projectA],
          }),
      );
      assert.deepStrictEqual(installed.source, prepared.source);
      assert.deepStrictEqual(installed.enabledProjectIds, [projectA]);
      assert.strictEqual((yield* record.list())[0]?.source?.commit, mainCommit);
      assert.isTrue(yield* fs.exists(path.join(checkout, "plugins", "joke", "plugin.json")));

      // The credential reached git only through its environment.
      assert.isAbove(calls.length, 0);
      const token = TOKEN;
      for (const call of calls) {
        assert.isFalse(
          call.args.some((arg) => arg.includes(token) || arg.includes("AUTHORIZATION")),
        );
        assert.isFalse(call.args.some((arg) => /^[a-z]+:\/\/[^/]*@/.test(arg)));
      }
      const fetch = calls.find((call) => call.args[0] === "fetch");
      const configured = Object.entries(fetch?.env ?? {}).filter(([key]) =>
        key.startsWith("GIT_CONFIG_"),
      );
      assert.isTrue(
        configured.some(
          ([key, value]) =>
            key.startsWith("GIT_CONFIG_KEY_") && /^http\..*\.extraheader$/.test(value ?? ""),
        ),
      );
      assert.isTrue(configured.some(([, value]) => value === HEADER));
      const gitConfig = yield* fs.readFileString(path.join(checkout, ".git", "config"));
      assert.notInclude(gitConfig, TOKEN);
      assert.notInclude(gitConfig, "AUTHORIZATION");
    }),
  ),
);

it.effect("resolves branches with a slash, tags, commits, and the default branch", () =>
  run(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { source, sourcesDir, mainCommit, featureCommit } = yield* setup();

      const feature = yield* source.prepare(treeUrl("feature/x/plugins/joke"));
      // Shallow and blobless: the parent commit and the folders outside the plugin are not here.
      const featureCheckout = path.join(sourcesDir, (feature.install as { staged: string }).staged);
      assert.strictEqual(git(featureCheckout, "rev-list", "--count", "HEAD"), "1");
      assert.include(
        git(featureCheckout, "rev-list", "--objects", "--missing=print", "HEAD"),
        "\n?",
      );
      assert.strictEqual(feature.source?.ref, "feature/x");
      assert.strictEqual(feature.source?.commit, featureCommit);
      assert.strictEqual(feature.source?.path, "plugins/joke");
      assert.strictEqual(feature.definition.version, "2.0.0");

      const tag = yield* source.prepare(treeUrl("v1/plugins/joke/"));
      assert.strictEqual(tag.source?.ref, "v1");
      assert.strictEqual(tag.source?.commit, mainCommit);
      assert.strictEqual(tag.definition.version, "1.0.0");

      const pinned = yield* source.prepare(treeUrl(`${featureCommit}/plugins/joke`));
      assert.strictEqual(pinned.source?.ref, featureCommit);
      assert.strictEqual(pinned.definition.version, "2.0.0");

      const solo = yield* source.prepare("https://github.com/octo/solo.git");
      assert.strictEqual(solo.definition.name, "solo");
      assert.strictEqual(solo.source?.ref, "main");
      assert.strictEqual(solo.source?.path, "");
      assert.deepStrictEqual(
        solo.definition.skills.map((entry) => entry.name),
        ["hi"],
      );
    }),
  ),
);

it.effect("reads an absolute folder path in the same review", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source, record, base } = yield* setup();
      const folder = path.join(base, "local-plugin");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(path.join(folder, "plugin.json"), manifest("local"));

      const prepared = yield* source.prepare(folder);
      assert.strictEqual(prepared.definition.name, "local");
      assert.deepStrictEqual(prepared.install, { root: folder });
      assert.isUndefined(prepared.source);
      assert.deepStrictEqual(yield* record.list(), []);

      const relative = yield* source.prepare("plugins/local").pipe(Effect.flip);
      assert.include(relative.message, "absolute folder path");
      const other = yield* source.prepare("https://gitlab.com/a/b").pipe(Effect.flip);
      assert.include(other.message, "github.com");
    }),
  ),
);

it.effect("rejects an escaping path before fetching, and links that leave the folder", () =>
  run(
    Effect.gen(function* () {
      const { source, record, sourcesDir, entries, calls } = yield* setup();

      const escaping = yield* source
        .prepare(treeUrl("main/plugins/..%2F..%2Fother"))
        .pipe(Effect.flip);
      assert.include(escaping.message, "unusable");
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      const link = yield* source.prepare(treeUrl("main/plugins/escape")).pipe(Effect.flip);
      assert.include(link.message, "symbolic link");
      assert.include(link.message, "outside the plugin folder");
      assert.include(link.message, "octo/plugins@");
      assert.deepStrictEqual(yield* entries(sourcesDir), [], "the failed checkout is deleted");

      // Links that each look inside the folder, but chain out of it through `e/e/e/../../..`,
      // which lands in the folder that holds the downloads.
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(sourcesDir, { recursive: true });
      yield* fs.writeFileString(path.join(sourcesDir, "..", "secret.txt"), "secret\n");
      const chain = yield* source
        .prepare("https://github.com/octo/links/tree/main/chain")
        .pipe(Effect.flip);
      assert.include(chain.message, "symbolic link");
      assert.include(chain.message, "outside the plugin folder");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      const loop = yield* source
        .prepare("https://github.com/octo/links/tree/main/loop")
        .pipe(Effect.flip);
      assert.include(loop.message, "symbolic link");
      assert.include(loop.message, "cannot be followed");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      // A link that stays inside the folder is fine.
      const inner = yield* source.prepare(treeUrl("main/plugins/inner"));
      assert.strictEqual(inner.definition.name, "inner");
      assert.deepStrictEqual(yield* record.list(), []);
    }),
  ),
);

it.effect("fails before recording when the folder is not a plugin or does not exist", () =>
  run(
    Effect.gen(function* () {
      const { source, record, sourcesDir, entries } = yield* setup();

      const empty = yield* source.prepare(treeUrl("main/plugins/empty")).pipe(Effect.flip);
      assert.include(empty.message, "is not a plugin folder");
      assert.include(empty.message, "octo/plugins@");
      assert.notInclude(empty.message, sourcesDir);

      const root = yield* source.prepare("https://github.com/octo/plugins").pipe(Effect.flip);
      assert.include(root.message, "is not a plugin folder");

      const missing = yield* source.prepare(treeUrl("main/plugins/nope")).pipe(Effect.flip);
      assert.include(missing.message, "was not found");

      assert.deepStrictEqual(yield* record.list(), []);
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("names the repository and the fix for a missing repository, ref, or credential", () =>
  run(
    Effect.gen(function* () {
      const { source, sourcesDir, entries } = yield* setup();

      const repository = yield* source
        .prepare("https://github.com/octo/private-thing")
        .pipe(Effect.flip);
      assert.include(repository.message, "octo/private-thing");
      assert.include(repository.message, "gh auth login");
      assert.include(repository.message, "Settings → Source control & issues");

      const ref = yield* source.prepare(treeUrl("nope/plugins/joke")).pipe(Effect.flip);
      assert.include(ref.message, "No branch or tag");
      assert.include(ref.message, "nope/plugins/joke");

      const shortCommit = yield* source.prepare(treeUrl("abc1234/plugins/joke")).pipe(Effect.flip);
      assert.include(shortCommit.message, "40-character commit");

      const unknownCommit = yield* source
        .prepare(treeUrl(`${"0".repeat(40)}/plugins/joke`))
        .pipe(Effect.flip);
      assert.include(unknownCommit.message, `commit ${"0".repeat(40)}`);

      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("does not fetch anonymously when the credential exists but cannot be used", () =>
  run(
    Effect.gen(function* () {
      const { source, calls, sourcesDir, entries } = yield* setup(
        Effect.fail(
          new SourceControlGitCredentialError({
            detail:
              "GitHub refused the credential for github.com. Run `gh auth login --hostname github.com` and retry.",
            reason: "failed",
          }),
        ),
      );
      const error = yield* source.prepare(treeUrl("main/plugins/joke")).pipe(Effect.flip);
      assert.include(error.message, "octo/plugins");
      assert.include(error.message, "GitHub refused the credential");
      assert.include(error.message, "gh auth login --hostname github.com");
      assert.include(error.message, "Settings → Source control & issues");
      assert.deepStrictEqual(calls, [], "git never ran, so nothing was read anonymously");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("reads a public repository without a header when the environment has no sign-in", () =>
  run(
    Effect.gen(function* () {
      const { source, calls, asked, mainCommit } = yield* setup(missingCredential);
      const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
      assert.strictEqual(prepared.definition.name, "joke");
      assert.strictEqual(prepared.source?.commit, mainCommit);
      assert.deepStrictEqual(asked, ["github.com octo/plugins"]);

      assert.isAbove(calls.length, 0);
      for (const call of calls) {
        const configured = Object.entries(call.env ?? {}).filter(([key]) =>
          key.startsWith("GIT_CONFIG_"),
        );
        assert.isFalse(configured.some(([, value]) => /extraheader/i.test(value ?? "")));
        assert.isFalse(configured.some(([, value]) => /^authorization:/i.test(value ?? "")));
        // Credential helpers stay off, so nothing else can supply one either.
        assert.isTrue(
          configured.some(
            ([key, value]) => key.startsWith("GIT_CONFIG_KEY_") && value === "credential.helper",
          ),
        );
      }
    }),
  ),
);

it.effect("names the repository and the sign-in fix when an anonymous read finds nothing", () =>
  run(
    Effect.gen(function* () {
      const { source, sourcesDir, entries } = yield* setup(missingCredential);
      const error = yield* source
        .prepare("https://github.com/octo/private-thing")
        .pipe(Effect.flip);
      assert.include(error.message, "octo/private-thing");
      assert.include(error.message, "no GitHub sign-in");
      assert.include(error.message, "gh auth login");
      assert.include(error.message, "Settings → Source control & issues");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("never puts the credential in an error", () =>
  run(
    Effect.gen(function* () {
      const { source } = yield* setup();
      const failures = [
        yield* source.prepare("https://github.com/octo/private-thing").pipe(Effect.flip),
        yield* source.prepare(treeUrl("main/plugins/empty")).pipe(Effect.flip),
        yield* source.prepare(treeUrl(`${"0".repeat(40)}/plugins/joke`)).pipe(Effect.flip),
      ];
      for (const failure of failures) {
        const text = JSON.stringify(failure) + failure.message;
        assert.notInclude(text, TOKEN);
        assert.notInclude(text, HEADER);
        assert.notInclude(text, Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
      }
    }),
  ),
);

it.effect("deletes a fetched checkout on cancel, and cancelling again is harmless", () =>
  run(
    Effect.gen(function* () {
      const { source, sourcesDir, entries } = yield* setup();
      const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
      const staged = (prepared.install as { staged: string }).staged;
      assert.deepStrictEqual(yield* entries(sourcesDir), [staged]);

      yield* source.discard(staged);
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
      yield* source.discard(staged);
      yield* source.discard("never-existed");

      const gone = yield* source.withStaged(staged, () => Effect.void).pipe(Effect.flip);
      assert.include(gone.message, "no longer available");
    }),
  ),
);

it.effect("deletes a fetched checkout nobody installed once it expires", () =>
  run(
    Effect.gen(function* () {
      const { source, sourcesDir, entries } = yield* setup();
      const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
      const staged = (prepared.install as { staged: string }).staged;
      assert.deepStrictEqual(yield* entries(sourcesDir), [staged]);

      yield* TestClock.adjust(Duration.sum(STAGED_PLUGIN_TTL, Duration.seconds(1)));
      const expired = yield* source.withStaged(staged, () => Effect.void).pipe(Effect.flip);
      assert.include(expired.message, "timed out");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("keeps a fetched checkout when installing it fails, so the user can retry", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source, record, base, sourcesDir, entries } = yield* setup();
      const folder = path.join(base, "joke-folder");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(path.join(folder, "plugin.json"), manifest("joke"));
      yield* record.install({ root: folder });

      const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
      const staged = (prepared.install as { staged: string }).staged;
      const duplicate = yield* source
        .withStaged(staged, (plugin) =>
          record.install({ root: plugin.root, source: plugin.source }),
        )
        .pipe(Effect.flip);
      assert.include(duplicate.message, "already installed");
      assert.deepStrictEqual(yield* entries(sourcesDir), [staged]);

      yield* record.uninstall("joke");
      yield* source.withStaged(staged, (plugin) =>
        record.install({ root: plugin.root, source: plugin.source }),
      );
      // Installed, so it is no longer waiting to expire.
      yield* TestClock.adjust(Duration.sum(STAGED_PLUGIN_TTL, Duration.seconds(1)));
      yield* source.discard(staged);
      assert.deepStrictEqual(yield* entries(sourcesDir), [staged]);
    }),
  ),
);

it.effect(
  "removes leftover downloads at start but keeps installed ones, and uninstall deletes them",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { source, record, base, remotes, sourcesDir, entries } = yield* setup();

        const kept = yield* source.prepare(treeUrl("main/plugins/joke"));
        const keptId = (kept.install as { staged: string }).staged;
        yield* source.withStaged(keptId, (plugin) =>
          record.install({ root: plugin.root, source: plugin.source }),
        );
        const abandoned = yield* source.prepare(treeUrl("main/plugins/dice"));
        const abandonedId = (abandoned.install as { staged: string }).staged;
        assert.deepStrictEqual(yield* entries(sourcesDir), [abandonedId, keptId].toSorted());

        const restarted = yield* makeSource({
          base,
          remotes,
          credential: signedIn,
          calls: [],
        });
        assert.deepStrictEqual(yield* entries(sourcesDir), [keptId]);
        const [listed] = yield* restarted.record.list();
        assert.strictEqual(listed?.name, "joke");
        assert.strictEqual(listed?.source?.repository, "octo/plugins");

        yield* restarted.record.uninstall("joke");
        assert.deepStrictEqual(yield* entries(sourcesDir), []);
        assert.isFalse(yield* fs.exists(path.join(sourcesDir, keptId)));
      }),
    ),
);

it.effect("reviews, installs, and uninstalls through the RPC handlers", () =>
  run(
    Effect.gen(function* () {
      const { source, record, sourcesDir, soloCommit, entries } = yield* setup();
      const rpc = makePluginRpcHandlers(record, source, unusedProjectContext);

      const review = yield* rpc[WS_METHODS.fidePluginsPrepare]({
        source: "  https://github.com/octo/solo  ",
      });
      assert.isFalse(isFidePluginMarketplace(review));
      if (isFidePluginMarketplace(review)) return;
      assert.doesNotThrow(() => encodePrepareResult(review));
      assert.strictEqual(review.name, "solo");
      assert.strictEqual(review.source?.commit, soloCommit);
      assert.deepStrictEqual(review.definition.skills, [{ name: "hi", description: "Does hi." }]);
      assert.deepStrictEqual(review.definition.mcpServers, [
        { name: "local", transport: "stdio", runs: "node ${PLUGIN_ROOT}/server.mjs --fast" },
        { name: "hosted", transport: "streamable-http", runs: "https://example.com/mcp" },
      ]);
      assert.deepStrictEqual((yield* rpc[WS_METHODS.fidePluginsList]({})).plugins, []);

      // Cancelling leaves nothing behind.
      yield* rpc[WS_METHODS.fidePluginsDiscard]({
        staged: (review.install as { staged: string }).staged,
      });
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
      const gone = yield* rpc[WS_METHODS.fidePluginsInstall](review.install).pipe(Effect.flip);
      assert.strictEqual(gone._tag, "FidePluginError");
      assert.include(gone.message, "no longer available");

      const again = yield* rpc[WS_METHODS.fidePluginsPrepare]({
        source: "https://github.com/octo/solo",
      });
      assert.isFalse(isFidePluginMarketplace(again));
      if (isFidePluginMarketplace(again)) return;
      const entry = yield* rpc[WS_METHODS.fidePluginsInstall]({
        ...again.install,
        enabledProjectIds: [projectA],
      });
      assert.strictEqual(entry.source?.repository, "octo/solo");
      assert.deepStrictEqual(entry.enabledProjectIds, [projectA]);
      assert.deepStrictEqual(
        (yield* rpc[WS_METHODS.fidePluginsList]({})).plugins.map((p) => p.name),
        ["solo"],
      );

      yield* rpc[WS_METHODS.fidePluginsUninstall]({ name: "solo" });
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("keeps the host's git configuration from running hooks or changing the checkout", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* fs.makeTempDirectoryScoped({ prefix: "fide-host-git-" });
      const hooks = path.join(config, "hooks");
      const marker = path.join(config, "hook-ran");
      yield* fs.makeDirectory(hooks, { recursive: true });
      yield* fs.writeFileString(
        path.join(hooks, "post-checkout"),
        `#!/bin/sh\necho ran > "${marker}"\n`,
      );
      yield* fs.chmod(path.join(hooks, "post-checkout"), 0o755);
      yield* fs.writeFileString(
        path.join(config, "gitconfig"),
        `[core]\n\thooksPath = ${hooks}\n\tsparseCheckoutCone = true\n`,
      );

      yield* Effect.gen(function* () {
        const { source, sourcesDir, calls, entries } = yield* setup();
        const prepared = yield* source.prepare(treeUrl("main/plugins/joke"));
        assert.strictEqual(prepared.definition.name, "joke");
        assert.isFalse(yield* fs.exists(marker), "the host's post-checkout hook did not run");
        const checkout = path.join(sourcesDir, (prepared.install as { staged: string }).staged);
        assert.deepStrictEqual(yield* entries(checkout), [".git", "plugins"]);

        const fetch = calls.find((call) => call.args[0] === "fetch");
        assert.strictEqual(fetch?.env?.GIT_LFS_SKIP_SMUDGE, "1");
        const configured = Object.entries(fetch?.env ?? {})
          .filter(([key]) => key.startsWith("GIT_CONFIG_KEY_"))
          .map(([key, value]) => [value, fetch?.env?.[key.replace("KEY", "VALUE")]]);
        assert.deepInclude(configured, ["core.hooksPath", "/dev/null"]);
        assert.deepInclude(configured, ["core.sparseCheckoutCone", "false"]);
        assert.deepInclude(configured, ["fetch.fsckObjects", "true"]);
      }).pipe(
        Effect.provideService(HostProcess.Environment, hostEnv(path.join(config, "gitconfig"))),
      );
    }),
  ),
);

it.effect("fails when the host's git configuration rewrites the repository's URL", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* fs.makeTempDirectoryScoped({ prefix: "fide-host-git-" });
      const rewrite = "https://user:hunter2@elsewhere.example/";
      yield* fs.writeFileString(
        path.join(config, "gitconfig"),
        `[url "${rewrite}"]\n\tinsteadOf = file://\n`,
      );

      yield* Effect.gen(function* () {
        const { source, calls, sourcesDir, entries } = yield* setup();
        const error = yield* source.prepare(treeUrl("main/plugins/joke")).pipe(Effect.flip);
        assert.include(error.message, "octo/plugins");
        assert.include(error.message, "insteadOf");
        assert.notInclude(error.message, "hunter2", "the rewritten URL can hold a password");
        assert.deepStrictEqual(
          calls.map((call) => call.args.slice(0, 2)),
          [["ls-remote", "--get-url"]],
          "nothing was fetched or listed",
        );
        assert.deepStrictEqual(yield* entries(sourcesDir), []);
      }).pipe(
        Effect.provideService(HostProcess.Environment, hostEnv(path.join(config, "gitconfig"))),
      );
    }),
  ),
);

it.effect("keeps every checkout a record points into, with or without a source", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { base, remotes, sourcesDir, entries } = yield* setup();
      const folder = path.join(sourcesDir, "recorded", "plugin");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(path.join(folder, "plugin.json"), manifest("recorded"));
      yield* fs.makeDirectory(path.join(sourcesDir, "stray"), { recursive: true });
      yield* fs.writeFileString(
        path.join(sourcesDir, "..", "plugins.json"),
        JSON.stringify({
          version: 1,
          plugins: [
            {
              name: "recorded",
              root: folder,
              inputs: {},
              enabledProjectIds: [],
              installedAt: "2026-11-27T00:00:00.000Z",
            },
          ],
        }),
      );

      const restarted = yield* makeSource({ base, remotes, credential: signedIn, calls: [] });
      assert.deepStrictEqual(yield* entries(sourcesDir), ["recorded"]);
      assert.deepStrictEqual(
        (yield* restarted.record.list()).map((plugin) => plugin.name),
        ["recorded"],
      );
    }),
  ),
);

it.effect("installs a folder inside Fide's downloads only from its GitHub URL", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source, record, sourcesDir, entries } = yield* setup();
      const folder = path.join(sourcesDir, "other", "plugin");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(path.join(folder, "plugin.json"), manifest("other"));

      const attempts: ReadonlyArray<Effect.Effect<void, PluginError>> = [
        Effect.asVoid(record.install({ root: folder })),
        Effect.asVoid(record.install({ root: path.join(folder, "..", "plugin") })),
        Effect.asVoid(source.prepare(folder)),
      ];
      for (const attempt of attempts) {
        const error = yield* Effect.flip(attempt);
        assert.include(error.message, "GitHub URL");
        assert.include(error.message, "downloaded");
      }
      assert.deepStrictEqual(yield* record.list(), []);
      assert.deepStrictEqual(yield* entries(sourcesDir), ["other"]);
    }),
  ),
);

it.effect("limits how many fetched plugins wait at once, and frees a slot on discard", () =>
  run(
    Effect.gen(function* () {
      const { source, entries, sourcesDir } = yield* setup();
      // Failed downloads give their slot back.
      for (let attempt = 0; attempt < 9; attempt++) {
        yield* source.prepare("https://github.com/octo/nope").pipe(Effect.flip);
      }
      const staged: string[] = [];
      for (let count = 0; count < 8; count++) {
        const prepared = yield* source.prepare("https://github.com/octo/solo");
        staged.push((prepared.install as { staged: string }).staged);
      }
      const full = yield* source.prepare("https://github.com/octo/solo").pipe(Effect.flip);
      assert.include(full.message, "8 fetched plugins");
      assert.include(full.message, "cancel");
      assert.deepStrictEqual(yield* entries(sourcesDir), staged.toSorted());

      yield* source.discard(staged[0] ?? "");
      const again = yield* source.prepare("https://github.com/octo/solo");
      assert.strictEqual(again.definition.name, "solo");
    }),
  ),
);

it.effect(
  "pins a folder digest across prepare and install and rejects local edits after preview",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { source, record } = yield* setup();
        const handlers = makePluginRpcHandlers(record, source, unusedProjectContext);
        const localRoot = yield* fs.makeTempDirectoryScoped({ prefix: "fide-plugin-digest-" });
        yield* fs.writeFileString(path.join(localRoot, "plugin.json"), manifest("local-digest"));
        yield* fs.makeDirectory(path.join(localRoot, "skills", "hi"), { recursive: true });
        yield* fs.writeFileString(
          path.join(localRoot, "skills", "hi", "SKILL.md"),
          "---\nname: hi\ndescription: Say hi.\n---\nHi.\n",
        );

        const prepared = yield* handlers[WS_METHODS.fidePluginsPrepare]({ source: localRoot });
        assert.isFalse(isFidePluginMarketplace(prepared));
        if (isFidePluginMarketplace(prepared)) return;
        assert.isTrue(prepared.digest?.startsWith("sha256:"));

        // Mutate a file after preview; install with expectedDigest must reject.
        yield* fs.writeFileString(
          path.join(localRoot, "skills", "hi", "SKILL.md"),
          "---\nname: hi\ndescription: Changed after preview.\n---\nHi.\n",
        );
        const mismatch = yield* handlers[WS_METHODS.fidePluginsInstall]({
          ...prepared.install,
          ...(prepared.digest === undefined ? {} : { expectedDigest: prepared.digest }),
        }).pipe(Effect.flip);
        assert.include(mismatch.message, "changed since it was previewed");

        // Re-preview and install with the matching digest succeeds and persists digest.
        const fresh = yield* handlers[WS_METHODS.fidePluginsPrepare]({ source: localRoot });
        assert.isFalse(isFidePluginMarketplace(fresh));
        if (isFidePluginMarketplace(fresh)) return;
        const installed = yield* handlers[WS_METHODS.fidePluginsInstall]({
          ...fresh.install,
          ...(fresh.digest === undefined ? {} : { expectedDigest: fresh.digest }),
        });
        assert.strictEqual(installed.digest, fresh.digest);
      }),
    ),
);

it.effect("enforces GitHub fetch file-count, file-size, total-size, and submodule limits", () =>
  run(
    Effect.gen(function* () {
      const { source, sourcesDir, entries } = yield* setup();

      const tooManyFiles = yield* source.prepare(treeUrl("main/plugins/joke")).pipe(
        Effect.provideService(PluginFetchLimits, {
          maxFiles: 1,
          maxFileBytes: 5 * 1024 * 1024,
          maxTotalBytes: 25 * 1024 * 1024,
        }),
        Effect.flip,
      );
      assert.include(tooManyFiles.message, "more than 1 files");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      const fileTooBig = yield* source.prepare(treeUrl("main/plugins/joke")).pipe(
        Effect.provideService(PluginFetchLimits, {
          maxFiles: 500,
          maxFileBytes: 10,
          maxTotalBytes: 25 * 1024 * 1024,
        }),
        Effect.flip,
      );
      assert.include(fileTooBig.message, "larger than 10 bytes");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      const totalTooBig = yield* source.prepare(treeUrl("main/plugins/joke")).pipe(
        Effect.provideService(PluginFetchLimits, {
          maxFiles: 500,
          maxFileBytes: 5 * 1024 * 1024,
          maxTotalBytes: 50,
        }),
        Effect.flip,
      );
      assert.include(totalTooBig.message, "larger than 50 bytes");
      assert.deepStrictEqual(yield* entries(sourcesDir), []);
    }),
  ),
);

it.effect("exports an installed plugin bundle and stages it cleanly on a target", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source: srcPluginSource, record: srcRecord } = yield* setup();
      const { source: dstPluginSource, record: dstRecord } = yield* setup();
      const srcHandlers = makePluginRpcHandlers(srcRecord, srcPluginSource, unusedProjectContext);
      const dstHandlers = makePluginRpcHandlers(dstRecord, dstPluginSource, unusedProjectContext);

      const localRoot = yield* fs.makeTempDirectoryScoped({ prefix: "fide-plugin-clone-src-" });
      yield* fs.writeFileString(path.join(localRoot, "plugin.json"), manifest("clone-demo"));
      yield* fs.makeDirectory(path.join(localRoot, "skills", "greet"), { recursive: true });
      yield* fs.writeFileString(
        path.join(localRoot, "skills", "greet", "SKILL.md"),
        "---\nname: greet\ndescription: Say hello.\n---\nHello.\n",
      );

      yield* srcHandlers[WS_METHODS.fidePluginsInstall]({ root: localRoot });
      const bundle = yield* srcHandlers[WS_METHODS.fidePluginsExportBundle]({
        name: "clone-demo",
      });
      assert.strictEqual(bundle.name, "clone-demo");
      assert.deepStrictEqual(
        bundle.files.map((file) => file.path),
        ["plugin.json", "skills/greet/SKILL.md"],
      );

      // Path traversal must be rejected before writing anything.
      const traversal = yield* dstHandlers[WS_METHODS.fidePluginsPrepareBundle]({
        files: [{ path: "../escape.txt", contentBase64: Buffer.from("nope").toString("base64") }],
      }).pipe(Effect.flip);
      assert.include(traversal.message, "Invalid file path");

      const prepared = yield* dstHandlers[WS_METHODS.fidePluginsPrepareBundle]({
        files: bundle.files,
      });
      assert.strictEqual(prepared.name, "clone-demo");
      assert.isTrue("staged" in prepared.install);

      const installed = yield* dstHandlers[WS_METHODS.fidePluginsInstall]({
        ...prepared.install,
        ...(prepared.digest === undefined ? {} : { expectedDigest: prepared.digest }),
      });
      assert.strictEqual(installed.name, "clone-demo");
      assert.strictEqual(installed.digest, prepared.digest);
      assert.strictEqual(installed.definition.status, "ok");

      // Exporting an uninstalled plugin folder directly by absolute path also succeeds.
      const uninstalledRoot = yield* fs.makeTempDirectoryScoped({
        prefix: "fide-plugin-clone-folder-",
      });
      yield* fs.writeFileString(
        path.join(uninstalledRoot, "plugin.json"),
        manifest("folder-clone"),
      );
      const folderBundle = yield* srcHandlers[WS_METHODS.fidePluginsExportBundle]({
        root: uninstalledRoot,
      });
      assert.strictEqual(folderBundle.name, "folder-clone");
      assert.deepStrictEqual(
        folderBundle.files.map((file) => file.path),
        ["plugin.json"],
      );

      // Relative paths must be rejected.
      const relativeErr = yield* srcHandlers[WS_METHODS.fidePluginsExportBundle]({
        root: "relative/plugin",
      }).pipe(Effect.flip);
      assert.include(relativeErr.message, "not an absolute folder path");
    }),
  ),
);

it.effect("lists plugins from a GitHub or local marketplace.json without staging a checkout", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { source, record, sourcesDir, entries } = yield* setup();
      const rpc = makePluginRpcHandlers(record, source, unusedProjectContext);

      // Local folder marketplace: root has .claude-plugin/marketplace.json and no plugin.json.
      const localCatalog = yield* fs.makeTempDirectoryScoped({ prefix: "fide-marketplace-" });
      yield* fs.makeDirectory(path.join(localCatalog, ".claude-plugin"), { recursive: true });
      yield* fs.makeDirectory(path.join(localCatalog, "plugins", "echo"), { recursive: true });
      yield* fs.writeFileString(
        path.join(localCatalog, "plugins", "echo", "plugin.json"),
        manifest("echo"),
      );
      yield* fs.writeFileString(
        path.join(localCatalog, ".claude-plugin", "marketplace.json"),
        JSON.stringify({
          name: "local-catalog",
          description: "Test catalog",
          plugins: [
            { name: "echo", source: "./plugins/echo", description: "Echoes messages" },
            { name: "solo", source: "https://github.com/octo/solo", description: "Remote plugin" },
            { name: "ignored", source: { source: "npm", package: "nope" } },
          ],
        }),
      );

      const listed = yield* rpc[WS_METHODS.fidePluginsPrepare]({ source: localCatalog });
      assert.isTrue(isFidePluginMarketplace(listed));
      if (!isFidePluginMarketplace(listed)) return;
      assert.strictEqual(listed.name, "local-catalog");
      assert.strictEqual(listed.manifestPath, ".claude-plugin/marketplace.json");
      assert.strictEqual(listed.skippedCount, 1);
      assert.deepStrictEqual(
        listed.plugins.map((entry) => entry.name),
        ["echo", "solo"],
      );
      assert.deepStrictEqual(yield* entries(sourcesDir), []);

      // Preparing a picked entry installs through the normal path.
      const picked = yield* rpc[WS_METHODS.fidePluginsPrepare]({
        source: listed.plugins[0]!.source,
      });
      assert.isFalse(isFidePluginMarketplace(picked));
      if (isFidePluginMarketplace(picked)) return;
      assert.strictEqual(picked.name, "echo");

      // GitHub marketplace repo: create a bare remote with marketplace.json + plugin subfolder.
      const remotesDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-market-remote-" });
      const workDir = path.join(remotesDir, "work");
      const bareRepo = path.join(remotesDir, "octo", "catalog.git");
      yield* fs.makeDirectory(path.join(workDir, ".claude-plugin"), { recursive: true });
      yield* fs.makeDirectory(path.join(workDir, "plugins", "hello"), { recursive: true });
      yield* fs.makeDirectory(path.join(remotesDir, "octo"), { recursive: true });
      yield* fs.writeFileString(
        path.join(workDir, "plugins", "hello", "plugin.json"),
        manifest("hello"),
      );
      yield* fs.writeFileString(
        path.join(workDir, ".claude-plugin", "marketplace.json"),
        JSON.stringify({
          name: "octo-catalog",
          plugins: [{ name: "hello", source: "./plugins/hello", description: "Says hello" }],
        }),
      );
      git(workDir, "init", "-b", "main");
      git(workDir, "add", ".");
      git(workDir, "commit", "-m", "init");
      git(remotesDir, "init", "--bare", "-b", "main", bareRepo);
      git(bareRepo, "config", "uploadpack.allowFilter", "true");
      git(bareRepo, "config", "uploadpack.allowAnySHA1InWant", "true");
      git(workDir, "remote", "add", "origin", bareRepo);
      git(workDir, "push", "--quiet", "origin", "--all");

      const base = yield* fs.makeTempDirectoryScoped({ prefix: "fide-market-state-" });
      const {
        source: ghSource,
        record: ghRecord,
        sourcesDir: ghSourcesDir,
      } = yield* makeSource({
        base,
        remotes: remotesDir,
        credential: signedIn,
        calls: [],
      });
      const ghRpc = makePluginRpcHandlers(ghRecord, ghSource, unusedProjectContext);
      const ghListed = yield* ghRpc[WS_METHODS.fidePluginsPrepare]({
        source: "https://github.com/octo/catalog",
      });
      assert.isTrue(isFidePluginMarketplace(ghListed));
      if (!isFidePluginMarketplace(ghListed)) return;
      assert.strictEqual(ghListed.name, "octo-catalog");
      assert.strictEqual(
        ghListed.plugins[0]?.source,
        "https://github.com/octo/catalog/tree/main/plugins/hello",
      );
      assert.deepStrictEqual(yield* entries(ghSourcesDir), []);

      // Picking that entry prepares and stages the plugin normally.
      const ghPrepared = yield* ghRpc[WS_METHODS.fidePluginsPrepare]({
        source: ghListed.plugins[0]!.source,
      });
      assert.isFalse(isFidePluginMarketplace(ghPrepared));
      if (isFidePluginMarketplace(ghPrepared)) return;
      assert.strictEqual(ghPrepared.name, "hello");
      assert.strictEqual(ghPrepared.source?.path, "plugins/hello");
    }),
  ),
);
