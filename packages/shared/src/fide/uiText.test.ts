import { describe, expect, it } from "vite-plus/test";

import { toFideUiText } from "./uiText.ts";

describe("toFideUiText", () => {
  it("names the products in full", () => {
    expect(toFideUiText("Sign in to T3 Connect, then reopen T3 Code.")).toBe(
      "Sign in to Fide Connect, then reopen Fide.",
    );
    expect(toFideUiText("Use at your own risk. T3 Tools’ liability is limited.")).toBe(
      "Use at your own risk. Fide’s liability is limited.",
    );
  });

  it("renames the bare T3 phrases users read", () => {
    expect(
      toFideUiText("Pass --base-dir with this T3 home. Sent to the T3 team from a T3 tool."),
    ).toBe("Pass --base-dir with this Fide home. Sent to the Fide team from a Fide tool.");
    for (const [upstream, fide] of [
      ["Restart the T3 server on {label}.", "Restart the Fide server on {label}."],
      [
        "The process is not a child of the T3 Server.",
        "The process is not a child of the Fide Server.",
      ],
      [
        "T3 process and T3 system footprint for T3 operations",
        "Fide process and Fide system footprint for Fide operations",
      ],
      ["Use T3 desktop for automatic return.", "Use Fide desktop for automatic return."],
      [
        "Resume conversations as T3 threads or a T3 thread.",
        "Resume conversations as Fide threads or a Fide thread.",
      ],
      ["Create\\nCreating\\nCreated\\nT3 threads", "Create\\nCreating\\nCreated\\nFide threads"],
      [
        "Links a user to a T3 environment or T3 environments.",
        "Links a user to a Fide environment or Fide environments.",
      ],
      ["T3 project file", "Fide project file"],
      ["T3 requests zero data retention.", "Fide requests zero data retention."],
      ["T3 could not ask for approval here.", "Fide could not ask for approval here."],
      [
        "When true, T3 stops this action's terminal.",
        "When true, Fide stops this action's terminal.",
      ],
      [
        "For example, t3 or t3/ produces t3/add-search. Leave empty for no prefix.",
        "For example, fide or fide/ produces fide/add-search. Leave empty for no prefix.",
      ],
    ] as const) {
      expect(toFideUiText(upstream), upstream).toBe(fide);
    }
  });

  it("renames t3 commands however they are shown", () => {
    for (const [upstream, fide] of [
      ["Run `t3 connect status`.", "Run `fide connect status`."],
      [
        "Run T3 Code's CLI as `t3` from any terminal.",
        "Run Fide's CLI as `fide` from any terminal.",
      ],
      ["npx t3 triage", "npx fide triage"],
      ["t3 triage", "fide triage"],
      ["sudo npx t3 browser setup", "sudo npx fide browser setup"],
      ["Use `npx t3@latest` if `t3` is missing.", "Use `npx fide@latest` if `fide` is missing."],
      ["t3 connect", "fide connect"],
      ["t3 connect link", "fide connect link"],
      ["t3 pair", "fide pair"],
      ["t3 auth pairing create", "fide auth pairing create"],
      [
        "t3 update --channel nightly --allow-downgrade",
        "fide update --channel nightly --allow-downgrade",
      ],
      ["run `t3 service uninstall`", "run `fide service uninstall`"],
      ["for example `t3 serve`", "for example `fide serve`"],
      ["From Sharing & access there, or t3 pair", "From Sharing & access there, or fide pair"],
      [
        "Run `{command}`, then restart t3 with your usual options.",
        "Run `{command}`, then restart fide with your usual options.",
      ],
      ["Stop t3 on {serverLabel}.", "Stop fide on {serverLabel}."],
      [
        "This does not update an installed t3 command.",
        "This does not update an installed fide command.",
      ],
      ["The t3 command is unavailable.", "The fide command is unavailable."],
      ["Could not install t3", "Could not install fide"],
      ["Could not add t3 to PATH", "Could not add fide to PATH"],
      ["Another t3 at {path} runs first.", "Another fide at {path} runs first."],
      ["t3", "fide"],
    ] as const) {
      expect(toFideUiText(upstream), upstream).toBe(fide);
    }
  });

  it("keeps HostedEmptyState's intentional sentence and renames its commands", () => {
    expect(
      toFideUiText("Your agents run on your computer. Start Fide or T3 Code there first."),
    ).toBe("Your agents run on your computer. Start Fide or T3 Code there first.");
    expect(toFideUiText("Start T3 Code there first.")).toBe("Start Fide there first.");
    expect(toFideUiText("Start Fide or T3 Code there first, then sign in to T3 Connect.")).toBe(
      "Start Fide or T3 Code there first, then sign in to Fide Connect.",
    );
  });

  it("keeps t3.json while renaming a command beside it", () => {
    expect(toFideUiText("Edit t3.json, then run `t3 serve` in this T3 Code project.")).toBe(
      "Edit t3.json, then run `fide serve` in this Fide project.",
    );
  });

  it("keeps names that are not the product or its CLI", () => {
    for (const text of [
      "Link your T3 Chat account.",
      "Set T3CODE_HOME or read ~/.t3/userdata.",
      "See https://t3.codes/docs and @t3tools/contracts.",
      "Open t3-thread://thread-1 in t3code://open.",
      "claude mcp add --transport http t3 {url}",
    ]) {
      expect(toFideUiText(text), text).toBe(text);
    }
  });
});
