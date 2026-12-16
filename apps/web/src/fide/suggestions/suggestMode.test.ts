import {
  IsoDateTime,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FideProviderEligibilityState } from "../providerEligibility";
import { diffArrivedSuggestions, formatSuggestionToastPreview } from "./pendingSuggestionCounts";
import {
  FIDE_SUGGEST_PLACEHOLDER,
  FIDE_SUGGEST_SURFACE_CLASS,
  fideComposerSuggestions,
} from "./fideComposerSuggestions";
import {
  canSuggestOnEnvironment,
  deriveDraftSuggestionTitle,
  shouldSuggestMessage,
} from "./useFideSuggestMode";

const ANTIGRAVITY = ProviderInstanceId.make("antigravity");
const CLAUDE_API = ProviderInstanceId.make("claude-api");

const sharedNonOwnerState = (hasOwner: boolean): FideProviderEligibilityState => ({
  status: "loaded",
  result: {
    accessScope: "shared",
    restricted: true,
    hasOwner,
    providers: [
      {
        instanceId: ANTIGRAVITY,
        driver: ProviderDriverKind.make("antigravity"),
        allowed: false,
        reason: "personal-oauth",
        message: "Personal subscriptions can't be shared with teammates.",
      },
      {
        instanceId: CLAUDE_API,
        driver: ProviderDriverKind.make("claudeAgent"),
        allowed: true,
      },
    ],
  },
});

describe("shouldSuggestMessage", () => {
  it("activates for non-owners on a blocked provider of an existing or draft owned shared thread", () => {
    expect(
      shouldSuggestMessage({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(true),
        selectedInstanceId: ANTIGRAVITY,
      }),
    ).toBe(true);
    expect(
      shouldSuggestMessage({
        isServerThread: false,
        isLocalDraftThread: true,
        eligibility: sharedNonOwnerState(true),
        selectedInstanceId: ANTIGRAVITY,
      }),
    ).toBe(true);
  });

  it("stays off when the selected provider is allowed (commercial credential), while optional suggest stays available", () => {
    expect(
      shouldSuggestMessage({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(true),
        selectedInstanceId: CLAUDE_API,
      }),
    ).toBe(false);
    expect(
      canSuggestOnEnvironment({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(true),
        selectedInstanceId: CLAUDE_API,
      }),
    ).toBe(true);
    expect(
      canSuggestOnEnvironment({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(false),
        selectedInstanceId: CLAUDE_API,
      }),
    ).toBe(false);
  });

  it("stays off when the environment has no owner to approve suggestions", () => {
    expect(
      shouldSuggestMessage({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(false),
        selectedInstanceId: ANTIGRAVITY,
      }),
    ).toBe(false);
  });

  it("stays off when neither server nor draft thread, or for unrestricted callers", () => {
    expect(
      shouldSuggestMessage({
        isServerThread: false,
        isLocalDraftThread: false,
        eligibility: sharedNonOwnerState(true),
        selectedInstanceId: ANTIGRAVITY,
      }),
    ).toBe(false);
    expect(
      shouldSuggestMessage({
        isServerThread: true,
        isLocalDraftThread: false,
        eligibility: {
          status: "loaded",
          result: {
            accessScope: "shared",
            restricted: false,
            hasOwner: true,
            providers: [
              {
                instanceId: ANTIGRAVITY,
                driver: ProviderDriverKind.make("antigravity"),
                allowed: true,
              },
            ],
          },
        },
        selectedInstanceId: ANTIGRAVITY,
      }),
    ).toBe(false);
  });
});

describe("deriveDraftSuggestionTitle", () => {
  it("uses the first non-empty line, collapses whitespace, and truncates long lines", () => {
    expect(deriveDraftSuggestionTitle("\n\n  Fix   the   login bug \nmore details")).toBe(
      "Fix the login bug",
    );
    expect(deriveDraftSuggestionTitle("   \n  ")).toBe("Suggested thread");
    const longLine = "a".repeat(95);
    const title = deriveDraftSuggestionTitle(longLine);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("diffArrivedSuggestions", () => {
  const threadA = ThreadId.make("thread-a");
  const entry = (id: string, text = "Run tests") => ({
    threadId: threadA,
    count: NonNegativeInt.make(1),
    latestSuggestionId: TrimmedNonEmptyString.make(id),
    latestAuthorName: TrimmedNonEmptyString.make("Alice"),
    latestText: text,
    latestCreatedAt: IsoDateTime.make("2026-12-09T12:00:00.000Z"),
  });

  it("suppresses toasts on initial load and reports only newly arrived suggestions afterwards", () => {
    const first = diffArrivedSuggestions(null, [entry("s-1")]);
    expect(first.arrived).toEqual([]);

    const unchanged = diffArrivedSuggestions(first.nextSeen, [entry("s-1")]);
    expect(unchanged.arrived).toEqual([]);

    const next = diffArrivedSuggestions(unchanged.nextSeen, [entry("s-2", "Deploy to dev")]);
    expect(next.arrived.map((item) => item.latestSuggestionId)).toEqual(["s-2"]);
  });

  it("truncates toast previews cleanly", () => {
    expect(formatSuggestionToastPreview("  hello\n   world  ")).toBe("hello world");
    const preview = formatSuggestionToastPreview("x".repeat(120), 20);
    expect(preview.length).toBeLessThanOrEqual(20);
    expect(preview.endsWith("…")).toBe(true);
  });
});

describe("fideComposerSuggestions", () => {
  it("defaults to non-suggesting mode with attachments and speech enabled", () => {
    const state = fideComposerSuggestions({});
    expect(state.isSuggesting).toBe(false);
    expect(state.allowAttachments).toBe(true);
    expect(state.allowSpeechControls).toBe(true);
    expect(state.mainSurfaceClassName).toBeUndefined();
    expect(state.placeholder).toBeNull();
    expect(state.controlsBarProps).toEqual({});
    expect(state.footerPrimaryActionsProps).toEqual({
      suggestingMessage: false,
      canToggleSuggestMessage: false,
      onToggleSuggestMessage: undefined,
    });
  });

  it("applies suggestion surface, placeholder, and disables attachments/speech when suggesting", () => {
    const onToggle = () => {};
    const getModelSuggestOnlyReason = () => "Owner approval required";
    const state = fideComposerSuggestions({
      suggestingMessage: true,
      canToggleSuggestMessage: true,
      onToggleSuggestMessage: onToggle,
      getModelSuggestOnlyReason,
    });
    expect(state.isSuggesting).toBe(true);
    expect(state.allowAttachments).toBe(false);
    expect(state.allowSpeechControls).toBe(false);
    expect(state.mainSurfaceClassName).toBe(FIDE_SUGGEST_SURFACE_CLASS);
    expect(state.placeholder).toBe(FIDE_SUGGEST_PLACEHOLDER);
    expect(state.controlsBarProps).toEqual({ getModelSuggestOnlyReason });
    expect(state.footerPrimaryActionsProps).toEqual({
      suggestingMessage: true,
      canToggleSuggestMessage: true,
      onToggleSuggestMessage: onToggle,
    });
  });
});
