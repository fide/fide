import type { FidePluginEntry } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildInstallInputs,
  buildUpdateInputs,
  hiddenSavedInputs,
  initialConfigureDraft,
  initialInstallDraft,
  pickDeclaredInputs,
  pluginHasInputs,
  visibleInputKeys,
  type InputSpecs,
} from "./pluginInputs";

const specs: InputSpecs = {
  sides: {
    type: "number",
    title: "Sides",
    description: "Number of sides.",
    default: 6,
    min: 2,
    max: 100,
  },
  verbose: {
    type: "boolean",
    title: "Verbose",
    description: "Verbose output.",
    default: true,
  },
  api_key: {
    type: "string",
    title: "API Key",
    description: "Secret key.",
    required: true,
    sensitive: true,
  },
  webhook_secret: {
    type: "string",
    title: "Webhook Secret",
    description: "Optional secret.",
    sensitive: true,
  },
};

describe("pluginInputs", () => {
  it("initializes install drafts with plain defaults and blank sensitive fields", () => {
    expect(initialInstallDraft(specs)).toEqual({
      sides: "6",
      verbose: true,
      api_key: "",
      webhook_secret: "",
    });
  });

  it("pre-fills non-sensitive template inputs while keeping sensitive fields blank", () => {
    expect(
      initialInstallDraft(specs, {
        sides: 20,
        verbose: false,
        api_key: "should-not-copy",
      }),
    ).toEqual({
      sides: "20",
      verbose: false,
      api_key: "",
      webhook_secret: "",
    });
  });

  it("blocks install when required or out-of-range inputs are invalid", () => {
    const missing = buildInstallInputs(specs, initialInstallDraft(specs));
    expect(missing).toEqual({ ok: false, errors: { api_key: "API Key is required." } });

    const outOfRange = buildInstallInputs(specs, {
      ...initialInstallDraft(specs),
      sides: "1",
      api_key: "sk-123",
    });
    expect(outOfRange).toEqual({ ok: false, errors: { sides: "Must be at least 2." } });

    const valid = buildInstallInputs(specs, {
      sides: "20",
      verbose: false,
      api_key: "sk-123",
      webhook_secret: "",
    });
    expect(valid).toEqual({
      ok: true,
      inputs: { sides: 20, verbose: false, api_key: "sk-123" },
    });
  });

  it("initializes configure drafts without secrets and keeps untouched secrets intact on update", () => {
    const entry = {
      inputs: { sides: 12, verbose: false },
    };
    const draft = initialConfigureDraft(specs, entry);
    expect(draft).toEqual({
      sides: "12",
      verbose: false,
      api_key: "",
      webhook_secret: "",
    });

    const redacted = new Set(["api_key", "webhook_secret"]);

    // Editing plain fields while leaving secrets blank omits secrets so the server keeps them.
    const editedPlain = buildUpdateInputs(specs, { ...draft, sides: "20" }, redacted, new Set());
    expect(editedPlain).toEqual({
      ok: true,
      inputs: { sides: 20, verbose: false },
      clearInputs: [],
    });

    // Emptying an optional plain field asks the server to return it to its default.
    expect(buildUpdateInputs(specs, { ...draft, sides: "" }, redacted, new Set())).toEqual({
      ok: true,
      inputs: { verbose: false },
      clearInputs: ["sides"],
    });

    // Rotating a required secret and clearing an optional secret.
    const rotated = buildUpdateInputs(
      specs,
      { ...draft, api_key: "sk-new" },
      redacted,
      new Set(["webhook_secret"]),
    );
    expect(rotated).toEqual({
      ok: true,
      inputs: { sides: 12, verbose: false, api_key: "sk-new" },
      clearInputs: ["webhook_secret"],
    });

    // Clearing a required secret is rejected client-side.
    const clearRequired = buildUpdateInputs(specs, draft, redacted, new Set(["api_key"]));
    expect(clearRequired).toEqual({
      ok: false,
      errors: { api_key: "API Key is required." },
    });
  });

  it("picks only inputs declared on a target and detects configurable plugins", () => {
    expect(pickDeclaredInputs({ sides: specs.sides! }, { sides: 8, api_key: "sk-1" })).toEqual({
      sides: 8,
    });
    const baseEntry: FidePluginEntry = {
      name: "test",
      root: "/plugins/test",
      inputs: {},
      enabledProjectIds: [],
      installedAt: "2026-11-28T00:00:00.000Z",
      definition: {
        status: "ok",
        format: "agent-plugins",
        skills: [],
        mcpServers: [],
        inputs: {},
        skipped: [],
        warnings: [],
      },
    };
    expect(pluginHasInputs(baseEntry)).toBe(false);
    expect(
      pluginHasInputs({
        ...baseEntry,
        definition: {
          ...(baseEntry.definition.status === "ok"
            ? baseEntry.definition
            : {
                status: "ok" as const,
                format: "agent-plugins" as const,
                skills: [],
                mcpServers: [],
                skipped: [],
                warnings: [],
              }),
          inputs: specs,
        },
      }),
    ).toBe(true);
  });

  it("evaluates conditional visibility, required checks, hidden-saved detection, and clearInputs", () => {
    const conditionalSpecs: InputSpecs = {
      mode: {
        type: "string",
        title: "Mode",
        description: "How Threebot runs.",
        default: "managed",
        options: [
          { value: "managed", label: "Run Threebot here" },
          { value: "existing", label: "Connect to an existing Threebot" },
        ],
      },
      gateway_url: {
        type: "string",
        title: "Gateway URL",
        description: "Loopback gateway URL.",
        required: true,
        when: { mode: "existing" },
      },
      password: {
        type: "string",
        title: "Password",
        description: "Gateway password.",
        sensitive: true,
        when: { mode: ["existing"] },
      },
    };

    const installDraft = initialInstallDraft(conditionalSpecs);
    expect(visibleInputKeys(conditionalSpecs, installDraft)).toEqual(["mode"]);
    expect(buildInstallInputs(conditionalSpecs, installDraft)).toEqual({
      ok: true,
      inputs: { mode: "managed" },
    });

    const existingDraft = { ...installDraft, mode: "existing" };
    expect(visibleInputKeys(conditionalSpecs, existingDraft)).toEqual([
      "mode",
      "gateway_url",
      "password",
    ]);
    expect(buildInstallInputs(conditionalSpecs, existingDraft)).toEqual({
      ok: false,
      errors: { gateway_url: "Gateway URL is required." },
    });

    // Rejects an invalid choice value.
    expect(buildInstallInputs(conditionalSpecs, { ...installDraft, mode: "invalid" })).toEqual({
      ok: false,
      errors: { mode: "Choose one of the available options." },
    });

    // Detects hidden saved plain values and secrets when switching back to managed mode.
    const savedInputs = { mode: "existing", gateway_url: "http://127.0.0.1:4123" };
    const redacted = new Set(["password"]);
    const switchedToManaged = {
      ...initialConfigureDraft(conditionalSpecs, { inputs: savedInputs }),
      mode: "managed",
    };
    const hidden = hiddenSavedInputs(conditionalSpecs, switchedToManaged, savedInputs, redacted);
    expect(hidden).toEqual([
      { key: "gateway_url", title: "Gateway URL", sensitive: false },
      { key: "password", title: "Password", sensitive: true },
    ]);

    // Keeping saved values omits hidden fields from both inputs and clearInputs.
    expect(buildUpdateInputs(conditionalSpecs, switchedToManaged, redacted, new Set())).toEqual({
      ok: true,
      inputs: { mode: "managed" },
      clearInputs: [],
    });

    // Clearing hidden values passes clearInputs for all hidden keys.
    expect(
      buildUpdateInputs(conditionalSpecs, switchedToManaged, redacted, new Set(), {
        clearHiddenKeys: hidden.map((entry) => entry.key),
      }),
    ).toEqual({
      ok: true,
      inputs: { mode: "managed" },
      clearInputs: ["gateway_url", "password"],
    });

    // Once saved with "Keep saved" (mode is already managed), later saves do not re-prompt.
    const alreadyKeptSaved = { mode: "managed", gateway_url: "http://127.0.0.1:4123" };
    expect(
      hiddenSavedInputs(
        conditionalSpecs,
        initialConfigureDraft(conditionalSpecs, { inputs: alreadyKeptSaved }),
        alreadyKeptSaved,
        redacted,
      ),
    ).toEqual([]);

    // Emptying a controlling optional string falls back to its manifest default for visibility
    // so form validation matches server clearInputs behavior.
    const defaultControlledSpecs: InputSpecs = {
      profile: {
        type: "string",
        title: "Profile",
        description: "Optional profile.",
        default: "local",
      },
      local_port: {
        type: "number",
        title: "Local port",
        description: "Port for local profile.",
        required: true,
        when: { profile: "local" },
      },
    };
    const clearedController = { profile: "", local_port: "" };
    expect(visibleInputKeys(defaultControlledSpecs, clearedController)).toEqual([
      "profile",
      "local_port",
    ]);
    expect(
      buildUpdateInputs(defaultControlledSpecs, clearedController, new Set(), new Set()),
    ).toEqual({
      ok: false,
      errors: { local_port: "Local port is required." },
    });
  });
});
