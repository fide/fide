import { TrimmedNonEmptyString } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { applyFideMessageSenderToContext } from "./messageSender.ts";
import type { ProviderEligibilityContext } from "./providerEligibility.ts";

const SHARED_OWNER: ProviderEligibilityContext = {
  accessScope: "shared",
  ownerUserId: "workspace_acme:user_owner",
  callerUserId: "workspace_acme:user_owner",
  isLoopback: false,
};

const SHARED_TEAMMATE: ProviderEligibilityContext = {
  accessScope: "shared",
  ownerUserId: "workspace_acme:user_owner",
  callerUserId: "workspace_acme:user_alice",
  isLoopback: false,
};

const PERSONAL: ProviderEligibilityContext = {
  accessScope: "personal",
  ownerUserId: "workspace_acme:user_owner",
  callerUserId: "workspace_acme:user_owner",
  isLoopback: false,
};

describe("applyFideMessageSenderToContext", () => {
  it("stamps verified caller userId and sanitized name on Shared environments", () => {
    const context = applyFideMessageSenderToContext(
      {
        version: 1,
        records: [],
        fideSender: {
          userId: "spoofed-user",
          name: TrimmedNonEmptyString.make("  Alice \u202E  Smith "),
        },
      },
      SHARED_TEAMMATE,
    );
    expect(context?.fideSender).toEqual({
      userId: "workspace_acme:user_alice",
      name: "Alice Smith",
    });
  });

  it("falls back to Owner or Teammate when no name is provided on Shared environments", () => {
    expect(applyFideMessageSenderToContext(undefined, SHARED_OWNER)?.fideSender).toEqual({
      userId: "workspace_acme:user_owner",
      name: "Owner",
    });
    expect(applyFideMessageSenderToContext(undefined, SHARED_TEAMMATE)?.fideSender).toEqual({
      userId: "workspace_acme:user_alice",
      name: "Teammate",
    });
  });

  it("strips fideSender on Personal and local environments", () => {
    const stripped = applyFideMessageSenderToContext(
      {
        version: 1,
        records: [],
        fideSender: {
          userId: "workspace_acme:user_owner",
          name: TrimmedNonEmptyString.make("Chris"),
        },
      },
      PERSONAL,
    );
    expect(stripped).toBeUndefined();
    expect(applyFideMessageSenderToContext(undefined, null)).toBeUndefined();
  });
});
