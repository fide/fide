import { desktopSocial } from "./createFideAuth";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";

import { fideApi } from "../api";
import { useFideAuth, useFideSession } from "./context";
import { EmailChip } from "./EmailChip";
import { SettingsRow, SettingsSection } from "./layout";
import { useFideQuery } from "./signOut";
import { Button, Input } from "@fide-work/ui";

const NAME_MAX_LENGTH = 80;
const SAVE_FAILED = "Could not save your name. Please try again.";

export interface LinkedAccountRecord {
  readonly id: string;
  readonly providerId: string;
  readonly accountId: string;
}

/** The trimmed name when it can be saved over `current`, otherwise null. */
export function nameToSave(draft: string, current: string): string | null {
  const trimmed = draft.trim();
  return trimmed === "" || trimmed === current ? null : trimmed;
}

/** Saves the account name and returns the message to show when it could not be saved. */
export async function saveAccountName(
  updateUser: (input: {
    name: string;
  }) => Promise<{ error: { message?: string | undefined } | null }>,
  name: string,
): Promise<string | null> {
  try {
    const result = await updateUser({ name });
    return result.error ? result.error.message || SAVE_FAILED : null;
  } catch {
    return SAVE_FAILED;
  }
}

export function linkCallbackErrorMessage(search: string): string | null {
  const code = new URLSearchParams(search).get("error")?.trim().toLowerCase();
  if (!code) return null;
  if (code === "account_already_linked_to_different_user") {
    return "That account is already linked to another Fide account. Sign in to that account to use it, or unlink it there first.";
  }
  if (code === "email_does_not_match") {
    return "That account uses a different email address.";
  }
  return "Could not link that account. Please try again.";
}

function cleanLinkCallbackUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete("error");
    parsed.searchParams.delete("ott");
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/** Human-readable provider label for Better Auth account rows. */
export function providerLabel(providerId: string): string {
  switch (providerId) {
    case "github":
      return "GitHub";
    case "google":
      return "Google";
    case "apple":
      return "Apple";
    case "credential":
      return "Password";
    default:
      return providerId;
  }
}

/** The signed-in account's email, editable name, and linked sign-in methods. Renders nothing while signed out. */
export function AccountSection(): ReactNode {
  const { data, refetch } = useFideSession();
  if (!data) return null;
  return (
    <>
      <SettingsSection title="Account">
        <EmailRow
          email={data.user.email}
          verified={Boolean(data.user.emailVerified)}
          onChanged={() => void refetch()}
        />
        <NameRow name={data.user.name} />
      </SettingsSection>
      <SignInMethodsSection />
    </>
  );
}

/** The slice of the auth client used to change the signed-in user's primary email. */
export interface EmailChangeClient {
  readonly emailOtp: {
    sendVerificationOtp(input: {
      email: string;
      type: "email-verification";
    }): Promise<{ error: { message?: string | undefined } | null }>;
    requestEmailChange(input: {
      newEmail: string;
      otp: string;
    }): Promise<{ error: { message?: string | undefined } | null }>;
    changeEmail(input: {
      newEmail: string;
      otp: string;
    }): Promise<{ error: { message?: string | undefined } | null }>;
  };
}

/** Sends a verification code to the user's current email before changing to a new address. */
export async function sendCurrentEmailCode(
  client: EmailChangeClient,
  currentEmail: string,
): Promise<string | null> {
  try {
    const result = await client.emailOtp.sendVerificationOtp({
      email: currentEmail,
      type: "email-verification",
    });
    return result.error ? result.error.message || "Could not send a verification code." : null;
  } catch {
    return "Could not reach the sign-in service. Please try again.";
  }
}

/** Submits the current-email code to send a confirmation code to `newEmail`. */
export async function requestPrimaryEmailChange(
  client: EmailChangeClient,
  input: { readonly newEmail: string; readonly currentOtp: string },
): Promise<string | null> {
  try {
    const result = await client.emailOtp.requestEmailChange({
      newEmail: input.newEmail,
      otp: input.currentOtp,
    });
    return result.error ? result.error.message || "Invalid or expired verification code." : null;
  } catch {
    return "Could not reach the sign-in service. Please try again.";
  }
}

/** Confirms the new primary email address with the code sent to `newEmail`. */
export async function confirmPrimaryEmailChange(
  client: EmailChangeClient,
  input: { readonly newEmail: string; readonly newOtp: string },
): Promise<string | null> {
  try {
    const result = await client.emailOtp.changeEmail({
      newEmail: input.newEmail,
      otp: input.newOtp,
    });
    return result.error ? result.error.message || "Invalid or expired verification code." : null;
  } catch {
    return "Could not reach the sign-in service. Please try again.";
  }
}

type EmailChangeStep = "idle" | "enter-new" | "verify-current" | "verify-new";

function EmailRow({
  email,
  verified,
  onChanged,
}: {
  readonly email: string;
  readonly verified: boolean;
  readonly onChanged: () => void;
}): ReactNode {
  const { authClient } = useFideAuth();
  const [step, setStep] = useState<EmailChangeStep>("idle");
  const [newEmail, setNewEmail] = useState("");
  const [currentOtp, setCurrentOtp] = useState("");
  const [newOtp, setNewOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setStep("idle");
    setNewEmail("");
    setCurrentOtp("");
    setNewOtp("");
    setError(null);
  }

  async function startChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = newEmail.trim().toLowerCase();
    if (!target || target === email.toLowerCase() || busy) return;
    setBusy(true);
    setError(null);
    const message = await sendCurrentEmailCode(authClient, email);
    setBusy(false);
    if (message) {
      setError(message);
    } else {
      setNewEmail(target);
      setCurrentOtp("");
      setStep("verify-current");
    }
  }

  async function submitCurrentCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = currentOtp.trim();
    if (!code || busy) return;
    setBusy(true);
    setError(null);
    const message = await requestPrimaryEmailChange(authClient, { newEmail, currentOtp: code });
    setBusy(false);
    if (message) {
      setError(message);
    } else {
      setNewOtp("");
      setStep("verify-new");
    }
  }

  async function confirmChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = newOtp.trim();
    if (!code || busy) return;
    setBusy(true);
    setError(null);
    const message = await confirmPrimaryEmailChange(authClient, { newEmail, newOtp: code });
    setBusy(false);
    if (message) {
      setError(message);
    } else {
      onChanged();
      reset();
    }
  }

  if (step === "idle") {
    return (
      <SettingsRow
        title="Email"
        description={verified ? "Used for email code sign-in." : "Unverified email address."}
        control={
          <div className="flex items-center gap-2">
            <span className="text-sm break-all">{email}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                reset();
                setStep("enter-new");
              }}
            >
              Change
            </Button>
          </div>
        }
      />
    );
  }

  if (step === "verify-current") {
    return (
      <SettingsRow
        title="Verify current email (1 of 2)"
        description={
          <>
            Enter the 6-digit code sent to <EmailChip>{email}</EmailChip> to switch to{" "}
            <EmailChip>{newEmail}</EmailChip>.
          </>
        }
        error={error}
        control={
          <form
            onSubmit={(event) => void submitCurrentCode(event)}
            aria-busy={busy}
            className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-96"
          >
            <Input
              name="currentOtp"
              aria-label="Current email verification code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={currentOtp}
              onChange={(event) => setCurrentOtp(event.target.value)}
              disabled={busy}
              autoFocus
            />
            <Button type="button" variant="ghost" disabled={busy} onClick={reset}>
              Cancel
            </Button>
            <Button type="submit" variant="outline" disabled={!currentOtp.trim() || busy}>
              {busy ? "Verifying…" : "Continue"}
            </Button>
          </form>
        }
      />
    );
  }

  if (step === "verify-new") {
    return (
      <SettingsRow
        title="Confirm new email (2 of 2)"
        description={
          <>
            Enter the 6-digit code sent to <EmailChip>{newEmail}</EmailChip>. No code is sent if
            that address already belongs to another Fide account.
          </>
        }
        error={error}
        control={
          <form
            onSubmit={(event) => void confirmChange(event)}
            aria-busy={busy}
            className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-96"
          >
            <Input
              name="otp"
              aria-label="New email verification code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={newOtp}
              onChange={(event) => setNewOtp(event.target.value)}
              disabled={busy}
              autoFocus
            />
            <Button type="button" variant="ghost" disabled={busy} onClick={reset}>
              Cancel
            </Button>
            <Button type="submit" variant="outline" disabled={!newOtp.trim() || busy}>
              {busy ? "Verifying…" : "Verify"}
            </Button>
          </form>
        }
      />
    );
  }

  return (
    <SettingsRow
      title="Email"
      error={error}
      control={
        <form
          onSubmit={(event) => void startChange(event)}
          aria-busy={busy}
          className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-96"
        >
          <Input
            name="newEmail"
            type="email"
            aria-label="New email address"
            placeholder="new@example.com"
            value={newEmail}
            onChange={(event) => setNewEmail(event.target.value)}
            disabled={busy}
            autoFocus
          />
          <Button type="button" variant="ghost" disabled={busy} onClick={reset}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="outline"
            disabled={
              !newEmail.trim() || newEmail.trim().toLowerCase() === email.toLowerCase() || busy
            }
          >
            {busy ? "Sending…" : "Send code"}
          </Button>
        </form>
      }
    />
  );
}

function SignInMethodsSection(): ReactNode {
  const { authClient } = useFideAuth();
  const methods = useFideQuery(fideApi.auth.getAuthMethods, {});

  const [accounts, setAccounts] = useState<ReadonlyArray<LinkedAccountRecord> | null>(null);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(() =>
    typeof window !== "undefined" ? linkCallbackErrorMessage(window.location.search) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads linked Better Auth accounts from the external auth service on mount
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void authClient
        .listAccounts()
        .then((result) => {
          if (!active) return;
          if (result.error) {
            setError(result.error.message || "Could not load sign-in methods.");
            setAccounts([]);
            return;
          }
          const rows = Array.isArray(result.data) ? result.data : [];
          setAccounts(
            rows.map((row) => ({
              id: row.id,
              providerId: row.providerId,
              accountId: row.accountId,
            })),
          );
        })
        .catch(() => {
          if (!active) return;
          setError("Could not reach the sign-in service.");
          setAccounts([]);
        });
    };
    refresh();
    window.addEventListener("fide-account-linked", refresh);
    return () => {
      active = false;
      window.removeEventListener("fide-account-linked", refresh);
    };
  }, [authClient]);

  async function handleLink(provider: "github" | "google" | "apple") {
    if (busyProvider) return;
    setBusyProvider(provider);
    setError(null);
    try {
      const callbackURL =
        typeof window !== "undefined" ? cleanLinkCallbackUrl(window.location.href) : "/";
      const desktop = desktopSocial.get(authClient);
      if (desktop) {
        await desktop.start(provider, true);
        return;
      }
      const result = await authClient.linkSocial({
        provider,
        callbackURL,
        errorCallbackURL: callbackURL,
      });
      if (result.error) {
        setError(result.error.message || `Could not link ${providerLabel(provider)}.`);
      }
    } catch {
      setError("Could not reach the sign-in service. Please try again.");
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleUnlink(account: LinkedAccountRecord) {
    if (busyProvider) return;
    setBusyProvider(account.id);
    setError(null);
    try {
      const result = await authClient.unlinkAccount({ accountId: account.id });
      if (result.error) {
        setError(
          result.error.message ||
            "Could not unlink that sign-in method. Sign in again recently if prompted.",
        );
      } else {
        setAccounts((current) => current?.filter((row) => row.id !== account.id) ?? []);
      }
    } catch {
      setError("Could not reach the sign-in service. Please try again.");
    } finally {
      setBusyProvider(null);
    }
  }

  const socialProviders: ReadonlyArray<"github" | "google" | "apple"> = [
    ...(methods?.github ? (["github"] as const) : []),
    ...(methods?.google ? (["google"] as const) : []),
    ...(methods?.apple ? (["apple"] as const) : []),
  ];

  const linkedList = accounts ?? [];

  return (
    <SettingsSection title="Sign-in methods">
      <SettingsRow
        title="Email code"
        description="Always available using your verified primary email above."
        error={error}
        control={<span className="text-xs text-muted-foreground">Enabled</span>}
      />
      {socialProviders.map((provider) => {
        const linked = linkedList.find((row) => row.providerId === provider);
        const isLastAccount = linkedList.length <= 1;
        return (
          <SettingsRow
            key={provider}
            title={providerLabel(provider)}
            description={
              linked
                ? `Connected to this Fide account.`
                : `Link ${providerLabel(provider)} to sign in with it.`
            }
            control={
              linked ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyProvider !== null || isLastAccount}
                  onClick={() => void handleUnlink(linked)}
                >
                  {busyProvider === linked.id ? "Removing…" : "Unlink"}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyProvider !== null}
                  onClick={() => void handleLink(provider)}
                >
                  {busyProvider === provider ? "Connecting…" : "Link"}
                </Button>
              )
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function NameRow({ name }: { readonly name: string }): ReactNode {
  const { authClient } = useFideAuth();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toSave = nameToSave(draft, name);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (toSave === null || busy) return;
    setBusy(true);
    setError(null);
    const message = await saveAccountName((input) => authClient.updateUser(input), toSave);
    setBusy(false);
    if (message) setError(message);
    else setEditing(false);
  }

  if (!editing) {
    return (
      <SettingsRow
        title="Name"
        control={
          <Button
            variant="outline"
            onClick={() => {
              setDraft(name);
              setError(null);
              setEditing(true);
            }}
          >
            <span className="break-words">{name || "Not set"}</span>
          </Button>
        }
      />
    );
  }
  return (
    <SettingsRow
      title="Name"
      error={error}
      control={
        <form
          onSubmit={(event) => void save(event)}
          aria-busy={busy}
          className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-96"
        >
          <Input
            name="name"
            aria-label="Name"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            disabled={busy}
            autoFocus
          />
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="outline" disabled={toSave === null || busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      }
    />
  );
}
