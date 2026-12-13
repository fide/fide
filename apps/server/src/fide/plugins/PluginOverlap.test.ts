import { suggestMcpServerName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";

import { matchingImport, httpEndpoint, stdioEndpoint } from "./PluginOverlap.ts";

it("compares HTTP origins and paths without query, fragment, credentials, or trailing slash", () => {
  const target = httpEndpoint("https://user:pass@EXAMPLE.com:443/a/../mcp/?key=secret#fragment");
  expect(target).toBe(httpEndpoint("https://example.com/mcp"));
  expect(target).not.toBe(httpEndpoint("https://example.com/other"));
  expect(target).not.toBe(httpEndpoint("http://example.com/mcp"));
  expect(httpEndpoint("file:///mcp")).toBeUndefined();
  expect(httpEndpoint("invalid")).toBeUndefined();
});

it.effect(
  "matches known stdio package invocations and plugin-relative executables conservatively",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(stdioEndpoint("/usr/bin/npx", ["-y", "@scope/mcp@1.0.0", "--mode", "a"], path)).toBe(
        stdioEndpoint("npx", ["@scope/mcp"], path),
      );
      expect(stdioEndpoint("npx", ["--package", "one", "two"], path)).toBeUndefined();
      expect(stdioEndpoint("node", ["server.js"], path)).toBeUndefined();
      expect(stdioEndpoint("./bin/mcp", [], path, "/plugins/one")).toBe(
        stdioEndpoint("/plugins/one/bin/mcp", [], path),
      );
      expect(stdioEndpoint("./bin/mcp", [], path, "/plugins/one")).not.toBe(
        stdioEndpoint("./bin/mcp", [], path, "/plugins/two"),
      );
    }).pipe(Effect.provide(Path.layer)),
);

it("compares import names, argument boundaries and references before redaction", () => {
  const source = {
    type: "stdio" as const,
    command: "node",
    args: ["a b"],
    env: [{ name: "TOKEN", value: "${A}", sensitive: false }],
  };
  const saved = { "demo-2": { transport: source } };
  expect(matchingImport("demo", source, saved)).toBe("demo-2");
  const legacy = {
    demo: { transport: { ...source, env: [{ name: "TOKEN", value: "${A}", sensitive: true }] } },
  };
  expect(matchingImport("demo", source, legacy)).toBe("demo");
  const long = "agent".repeat(30);
  const numbered = suggestMcpServerName(long, new Set([suggestMcpServerName(long, new Set())]));
  expect(matchingImport(long, source, { [numbered]: { transport: source } })).toBe(numbered);
  expect(
    matchingImport(
      "demo",
      { ...source, env: [{ name: "TOKEN", value: "literal", sensitive: true }] },
      saved,
    ),
  ).toBeUndefined();
  expect(matchingImport("demo", { ...source, args: ["a", "b"] }, saved)).toBeUndefined();
  expect(
    matchingImport(
      "demo",
      { ...source, env: [{ name: "TOKEN", value: "${B}", sensitive: false }] },
      saved,
    ),
  ).toBeUndefined();
});
