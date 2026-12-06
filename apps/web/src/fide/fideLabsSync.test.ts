import { describe, expect, it, vi } from "vite-plus/test";

import {
  computeClientLabsPatch,
  computeServerLabsPatch,
  extractLabsPatch,
  saveFideLabsPatch,
  setFideLabsPatchSaver,
} from "./fideLabsSync";

describe("extractLabsPatch", () => {
  it("keeps only the Labs switches", () => {
    expect(
      extractLabsPatch({
        boringSidebarEnabled: true,
        boringSidebarMultilineRows: false,
        guestSharingEnabled: true,
        linkedEnvironmentsEnabled: false,
        promptSuggestionsEnabled: true,
        simlockDeviceHostsEnabled: false,
        fastWorktreeCheckout: true,
        theme: "dark",
      } as Parameters<typeof extractLabsPatch>[0]),
    ).toEqual({
      boringSidebarEnabled: true,
      boringSidebarMultilineRows: false,
      guestSharingEnabled: true,
      linkedEnvironmentsEnabled: false,
      promptSuggestionsEnabled: true,
      simlockDeviceHostsEnabled: false,
      fastWorktreeCheckout: true,
    });
  });

  it("returns null without a Labs switch", () => {
    expect(extractLabsPatch({})).toBeNull();
    expect(extractLabsPatch({ other: true } as Parameters<typeof extractLabsPatch>[0])).toBeNull();
  });

  it("ignores values that are not booleans", () => {
    expect(
      extractLabsPatch({ guestSharingEnabled: undefined, fastWorktreeCheckout: "yes" }),
    ).toBeNull();
  });
});

describe("computeClientLabsPatch", () => {
  const current = { boringSidebarEnabled: false, boringSidebarMultilineRows: false };

  it("applies a stored value the client does not have yet", () => {
    expect(computeClientLabsPatch({ boringSidebarEnabled: true }, undefined, current)).toEqual({
      boringSidebarEnabled: true,
    });
  });

  it("applies both client switches and ignores server ones", () => {
    expect(
      computeClientLabsPatch(
        { boringSidebarEnabled: true, boringSidebarMultilineRows: true, guestSharingEnabled: true },
        undefined,
        current,
      ),
    ).toEqual({ boringSidebarEnabled: true, boringSidebarMultilineRows: true });
  });

  it("skips a switch the account has no value for", () => {
    expect(computeClientLabsPatch({}, undefined, { ...current, boringSidebarEnabled: true })).toBe(
      null,
    );
  });

  it("applies a reverse toggle from true to false", () => {
    expect(
      computeClientLabsPatch(
        { boringSidebarEnabled: false },
        { boringSidebarEnabled: true },
        { ...current, boringSidebarEnabled: true },
      ),
    ).toEqual({ boringSidebarEnabled: false });
  });

  it("skips a value already applied this session", () => {
    expect(
      computeClientLabsPatch(
        { boringSidebarEnabled: false },
        { boringSidebarEnabled: false },
        { ...current, boringSidebarEnabled: false },
      ),
    ).toBeNull();
  });

  it("does not revert a local change while its save to the account is in flight", () => {
    expect(
      computeClientLabsPatch(
        { boringSidebarEnabled: false },
        { boringSidebarEnabled: false },
        { ...current, boringSidebarEnabled: true },
      ),
    ).toBeNull();
  });

  it("skips a value the client already has", () => {
    expect(
      computeClientLabsPatch({ boringSidebarEnabled: true }, undefined, {
        ...current,
        boringSidebarEnabled: true,
      }),
    ).toBeNull();
  });
});

describe("computeServerLabsPatch", () => {
  const defaults = {
    guestSharingEnabled: false,
    linkedEnvironmentsEnabled: false,
    promptSuggestionsEnabled: false,
    simlockDeviceHostsEnabled: false,
    fastWorktreeCheckout: false,
  };

  it("pushes stored values to a newly connected environment still on defaults", () => {
    expect(
      computeServerLabsPatch(
        { guestSharingEnabled: true, promptSuggestionsEnabled: true, linkedEnvironmentsEnabled: false },
        undefined,
        defaults,
        {},
      ),
    ).toEqual({ guestSharingEnabled: true, promptSuggestionsEnabled: true });
  });

  it("skips switches the account has no value for", () => {
    expect(computeServerLabsPatch({}, undefined, { ...defaults, guestSharingEnabled: true }, {})).toBe(
      null,
    );
  });

  it("ignores client switches", () => {
    expect(
      computeServerLabsPatch({ boringSidebarEnabled: true }, undefined, defaults, {}),
    ).toBeNull();
  });

  it("pushes a reverse toggle from true to false", () => {
    expect(
      computeServerLabsPatch(
        { simlockDeviceHostsEnabled: false },
        { simlockDeviceHostsEnabled: true },
        { ...defaults, simlockDeviceHostsEnabled: true },
        {},
      ),
    ).toEqual({ simlockDeviceHostsEnabled: false });
  });

  it("does not push a value already applied to this environment", () => {
    expect(
      computeServerLabsPatch(
        { guestSharingEnabled: true },
        { guestSharingEnabled: true },
        { ...defaults, guestSharingEnabled: false },
        {},
      ),
    ).toBeNull();
  });

  it("does not push a value the server already has", () => {
    expect(
      computeServerLabsPatch(
        { guestSharingEnabled: true },
        undefined,
        { ...defaults, guestSharingEnabled: true },
        {},
      ),
    ).toBeNull();
  });

  it("does not revert a local change while its save to the account is in flight", () => {
    expect(
      computeServerLabsPatch(
        { guestSharingEnabled: false },
        { guestSharingEnabled: false },
        { ...defaults, guestSharingEnabled: true },
        {},
      ),
    ).toBeNull();
  });

  it("pushes only the switches that changed", () => {
    expect(
      computeServerLabsPatch(
        { guestSharingEnabled: true, linkedEnvironmentsEnabled: true },
        { guestSharingEnabled: true, linkedEnvironmentsEnabled: false },
        { ...defaults, guestSharingEnabled: true },
        {},
      ),
    ).toEqual({ linkedEnvironmentsEnabled: true });
  });

  it("sends fastWorktreeCheckout only to servers that support it", () => {
    const stored = { fastWorktreeCheckout: true, guestSharingEnabled: true };
    expect(computeServerLabsPatch(stored, undefined, defaults, undefined)).toEqual({
      guestSharingEnabled: true,
    });
    expect(computeServerLabsPatch(stored, undefined, defaults, null)).toEqual({
      guestSharingEnabled: true,
    });
    expect(
      computeServerLabsPatch(stored, undefined, defaults, { fastWorktreeCheckout: false }),
    ).toEqual({ guestSharingEnabled: true });
    expect(
      computeServerLabsPatch(stored, undefined, defaults, { fastWorktreeCheckout: true }),
    ).toEqual({ fastWorktreeCheckout: true, guestSharingEnabled: true });
  });

  it("returns null when only an unsupported switch differs", () => {
    expect(
      computeServerLabsPatch({ fastWorktreeCheckout: true }, undefined, defaults, {}),
    ).toBeNull();
  });
});

describe("saveFideLabsPatch", () => {
  it("does nothing without a registered saver", () => {
    setFideLabsPatchSaver(null);
    expect(() => saveFideLabsPatch({ guestSharingEnabled: true })).not.toThrow();
  });

  it("passes only Labs switches to the saver", () => {
    const save = vi.fn();
    setFideLabsPatchSaver(save);
    saveFideLabsPatch({
      guestSharingEnabled: true,
      theme: "dark",
    } as Parameters<typeof saveFideLabsPatch>[0]);
    saveFideLabsPatch({ theme: "dark" } as Parameters<typeof saveFideLabsPatch>[0]);
    setFideLabsPatchSaver(null);
    saveFideLabsPatch({ guestSharingEnabled: false });
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith({ guestSharingEnabled: true });
  });
});
