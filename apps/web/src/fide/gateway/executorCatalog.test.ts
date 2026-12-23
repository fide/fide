import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  communityListings,
  communitySource,
  describeSource,
  hasPublicSource,
  officialSource,
  originalListing,
} from "./executorCatalog";
import { createGatewayClient } from "./gatewayClient";

const entry = {
  name: "@example.executor.community/calendar",
  commit: "a".repeat(40),
  description: "Calendar",
};
const reference =
  "https://api.executor.sh/api/registry/source?name=%40example.executor.community%2Fcalendar&commit=" +
  entry.commit;
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
it("reads public source without workspace credentials and requests the listed revision", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([entry]))
    .mockResolvedValueOnce(
      Response.json({ publication: entry, files: [{ path: "index.ts", content: "test" }] }),
    );
  vi.stubGlobal("fetch", fetchMock);
  expect(await communityListings(signal)).toEqual({ ok: true, data: [entry] });
  expect((await communitySource(entry, signal)).ok).toBe(true);
  expect(String(fetchMock.mock.calls[1]?.[0])).toBe(reference);
  for (const [, init] of fetchMock.mock.calls)
    expect(init).toEqual({
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal,
    });
});
it("rejects substituted snapshots and unavailable revisions", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          publication: { ...entry, commit: "b".repeat(40) },
          files: [{ path: "index.ts", content: "test" }],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 })),
  );
  expect(await communitySource(entry, signal)).toMatchObject({
    ok: false,
    error: { kind: "drift" },
  });
  expect(await communitySource(entry, signal)).toMatchObject({ ok: false, error: { status: 404 } });
});
it("only links matching Executor origins", () => {
  expect(originalListing({ ...entry, reference })).toBe(
    "https://executor.sh/explore/example.executor.community/calendar",
  );
  expect(originalListing({ ...entry, reference: "app:abc" })).toBeNull();
  expect(originalListing({ ...entry, reference, commit: "b".repeat(40) })).toBeNull();
});
it("sends the reviewed package and revision to the workspace copy operation and surfaces denial", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({ message: "Denied" }, { status: 403 }),
  );
  const result = await createGatewayClient({ fetch: fetchMock }).installCommunityApp(
    "team",
    "My calendar",
    entry,
  );
  expect(result).toMatchObject({ ok: false, error: { kind: "forbidden" } });
  expect(fetchMock.mock.calls[0]?.[0]).toBe("/fide/gateway/api/organizations/team/apps/copies");
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({
      name: "My calendar",
      from: { package: entry.name, commit: entry.commit },
    }),
  });
});

it("reads an official app's source only when it matches the catalog entry", async () => {
  const official = {
    id: "linear",
    package: "@executor.sh/linear",
    name: "Linear",
    description: "",
    auth: [],
    icons: [],
  };
  const files = [{ path: "index.ts", content: "test" }];
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ package: official.package, files }))
    .mockResolvedValueOnce(Response.json({ package: "@executor.sh/other", files }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await officialSource(official, signal)).toMatchObject({ ok: true, data: { files } });
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://catalog.executor.sh/apps/linear.json");
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
  expect(await officialSource(official, signal)).toMatchObject({
    ok: false,
    error: { kind: "drift" },
  });
  expect(hasPublicSource(official)).toBe(true);
  expect(hasPublicSource({ ...official, id: "https://gateway.example/openapi.json" })).toBe(false);
});
it("finds the readme and skills in published source", () => {
  expect(
    describeSource([
      { path: "docs/README.md", content: "nested" },
      { path: "README.md", content: "# App\n" },
      { path: "skills/review/SKILL.md", content: "Review" },
      { path: "skills/review/extra.md", content: "Extra" },
    ]),
  ).toEqual({ readme: "# App", skills: [{ name: "review", content: "Review" }] });
  expect(describeSource([{ path: "README.md", content: "AAAA", encoding: "base64" }])).toEqual({
    readme: undefined,
    skills: [],
  });
});
