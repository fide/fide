import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, it, expect } from "vite-plus/test";
import {
  formatHostedThreadLink,
  formatThreadLink,
  hostedThreadLink,
  parseThreadLinkHref,
  threadLinkRefs,
} from "../threadLinks.ts";
import { threadPrefixes } from "./threadOrigins.ts";

const ref = { environmentId: EnvironmentId.make("there"), threadId: ThreadId.make("chat:a%2Fb") };
const local = EnvironmentId.make("here");
describe("Fide thread references", () => {
  it.each(["https://fide.work", "https://dev.fide.work", "https://app.t3.codes"])(
    "round trips copied and pasted links from %s",
    (origin) => {
      const href = hostedThreadLink(ref, origin);
      expect(parseThreadLinkHref(href)).toEqual({ ...ref, hosted: true });
      for (const markdown of [
        href + ".",
        "<" + href + ">",
        formatHostedThreadLink(ref, "A", origin),
      ]) {
        expect(threadLinkRefs(markdown, local)).toEqual([ref]);
      }
    },
  );
  it("accepts only the configured origin and valid paths", () => {
    expect(threadPrefixes("https://app.t3.codes", "https://preview.example:443/path")).toContain(
      "https://preview.example/threads/",
    );
    for (const href of [
      "https://fide.work.example/threads/a/b",
      "https://user@fide.work/threads/a/b",
      "https://fide.work/threads/a/%ZZ",
      "https://fide.work/threads/a/b/c",
      "fide-thread://v1/t",
    ]) {
      expect(parseThreadLinkHref(href)).toBeNull();
      expect(threadLinkRefs(href, local)).toEqual([]);
    }
  });
  it("keeps persisted results readable by stock clients", () => {
    expect(formatThreadLink(ref)).toBe("<t3-thread://v2/there/chat:a%2Fb>");
    const chip = formatThreadLink(ref, "Title", "fide-display");
    expect(chip).toBe("[Title](fide-thread://v2/there/chat:a%2Fb)");
    expect(threadLinkRefs(chip, local)[0]).toEqual(ref);
  });
});
