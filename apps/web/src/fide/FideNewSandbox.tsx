import { useFideSession } from "@fide-work/auth/react";
import { useRouter } from "@tanstack/react-router";
import { useAction, useConvexAuth, useMutation } from "convex/react";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import {
  type AccessMode,
  type BoatMachineType,
  type CloudAutoPauseMode,
  type CloudHostKind,
  cloudApi,
  cloudErrorMessage,
} from "./convexApi";
import { FideAccessModeCards, FideSharedProviderNote } from "./FideAccessModeChoice";
import { fideCloudAuth } from "./FideCloudProvider";
import {
  BoatHostLogo,
  E2bHostLogo,
  FideHostingProviderConnect,
  FideHostLogo,
  SpritesHostLogo,
} from "./FideHostingProviders";
import { FideWelcomeDialog } from "./FideWelcomeDialog";
import { switchToWorkspace, useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";

/** Whether this client can create cloud sandboxes at all; false without Fide Cloud. */
export const fideCloudSandboxesAvailable = fideCloudAuth !== null;

export const FIDE_SANDBOX_MODE_CARD = {
  title: "Cloud sandbox",
  description: "Create a sandbox in your Fide workspace.",
} as const;

type HostChoice = "fide" | CloudHostKind;

const ADD_ACCOUNT_VALUE = "__add_account__";

// Matches current template defaults (E2B publish.mjs: 2 vCPU / 4 GB / 10 GB; Sprites: 8 vCPU / 8 GB / 99 GB;
// Boat tiers from `@boatdev/sdk`: small / default / large / xlarge).
const HOST_DEFAULT_SPECS: Record<HostChoice, string> = {
  fide: "2 vCPU · 4 GB · 10 GB",
  e2b: "2 vCPU · 4 GB · 10 GB",
  sprites: "8 vCPU · 8 GB · 99 GB",
  boat: "4 vCPU · 8 GB · 51 GB",
};

const BOAT_MACHINE_OPTIONS: readonly {
  readonly value: BoatMachineType;
  readonly label: string;
  readonly specs: string;
}[] = [
  { value: "small", label: "Small", specs: "2 vCPU · 4 GB · 51 GB" },
  { value: "default", label: "Default", specs: "4 vCPU · 8 GB · 51 GB" },
  { value: "large", label: "Large", specs: "8 vCPU · 16 GB · 111 GB" },
  { value: "xlarge", label: "X-Large", specs: "16 vCPU · 32 GB · 251 GB" },
];

const ACCESS_MODE_DESCRIPTIONS: Record<AccessMode, string> = {
  personal:
    "Only you can see and connect to this sandbox. You can use your personal provider sign-ins directly.",
  shared: "Workspace members can discover and connect.",
};

function nextSandboxName(existingNames: readonly string[] | undefined): string {
  const taken = new Set((existingNames ?? []).map((name) => name.toLowerCase()));
  let index = 1;
  while (taken.has(`sandbox-${index}`)) {
    index += 1;
  }
  return `sandbox-${index}`;
}

/** Creates a cloud sandbox in the signed-in workspace; render only where sandboxes are available. */
export function FideNewSandbox({ onCreated }: { readonly onCreated: () => void }) {
  const router = useRouter();
  const session = useFideSession();
  const convex = useConvexAuth();
  const signedIn = Boolean(session.data && convex.isAuthenticated);
  const { workspaces, workspace } = useFideActiveWorkspace();
  const [signingIn, setSigningIn] = useState(false);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  if (session.isPending || convex.isLoading || (signedIn && !workspaces)) {
    return <p className="text-sm text-muted-foreground">Checking your Fide account…</p>;
  }
  if (!signedIn) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          Sign in with your Fide account to create a sandbox.
        </p>
        <Button onClick={() => setSigningIn(true)}>Sign in with Fide</Button>
        <FideWelcomeDialog open={signingIn} onOpenChange={setSigningIn} />
      </div>
    );
  }
  const targetWorkspace =
    (selectedWorkspaceId ? workspaces?.find((ws) => ws.publicId === selectedWorkspaceId) : null) ??
    workspace;
  if (!targetWorkspace) {
    return <p className="text-sm text-muted-foreground">Create a workspace to use sandboxes.</p>;
  }
  const hasMultipleWorkspaces = Boolean(workspaces && workspaces.length > 1);
  return (
    <div className="space-y-4">
      {hasMultipleWorkspaces && workspaces ? (
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">Workspace</span>
          <Select
            value={targetWorkspace.publicId}
            onValueChange={(value) => {
              if (value) setSelectedWorkspaceId(value);
            }}
          >
            <SelectTrigger aria-label="Workspace">
              <SelectValue>{targetWorkspace.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {workspaces.map((ws) => (
                <SelectItem key={ws.publicId} value={ws.publicId}>
                  {ws.name}
                  {ws.role !== "owner" ? ` (${ws.role})` : ""}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </label>
      ) : null}
      {targetWorkspace.role !== "owner" ? (
        <p className="text-sm text-muted-foreground">
          Only a workspace owner can create sandboxes for {targetWorkspace.name}.
        </p>
      ) : (
        <FideNewSandboxForm
          key={targetWorkspace.publicId}
          workspacePublicId={targetWorkspace.publicId}
          onCreated={() => {
            if (workspace && targetWorkspace.publicId !== workspace.publicId) {
              switchToWorkspace(router, targetWorkspace);
            }
            onCreated();
          }}
        />
      )}
    </div>
  );
}

function FideNewSandboxForm({
  workspacePublicId,
  onCreated,
}: {
  readonly workspacePublicId: string;
  readonly onCreated: () => void;
}) {
  const environments = useSignedInQuery(cloudApi.environments.list, { workspacePublicId });
  const pauseDefaults = useSignedInQuery(cloudApi.environments.defaults, { workspacePublicId });
  const hosting = useSignedInQuery(cloudApi.hostingAccounts.settings, { workspacePublicId });
  const create = useMutation(cloudApi.environments.create);
  const connectHost = useAction(cloudApi.hostingAccounts.connect);
  const beginBoatOAuth = useAction(cloudApi.hostingAccounts.beginOAuth);

  const [nameInput, setNameInput] = useState<string | null>(null);
  const [minutesInput, setMinutesInput] = useState<string | null>(null);
  const [pauseModeInput, setPauseModeInput] = useState<CloudAutoPauseMode | null>(null);
  const [selectedHostKind, setSelectedHostKind] = useState<HostChoice | null>(null);
  const [boatMachineType, setBoatMachineType] = useState<BoatMachineType>("default");
  const [accessMode, setAccessMode] = useState<AccessMode>("personal");
  const [selectedAccountByKind, setSelectedAccountByKind] = useState<
    Partial<Record<CloudHostKind, string>>
  >({});
  const [addingAccountForKind, setAddingAccountForKind] = useState<CloudHostKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const accounts = hosting?.accounts ?? [];
  const defaultAccount =
    accounts.find((account) => account.publicId === hosting?.defaultAccountId) ?? null;
  const fideHostedAvailable = hosting?.fideHostedAvailable ?? false;
  const defaultHostKind: HostChoice = defaultAccount
    ? defaultAccount.hostKind
    : fideHostedAvailable
      ? "fide"
      : (accounts[0]?.hostKind ?? "e2b");
  const hostKind: HostChoice = selectedHostKind ?? defaultHostKind;

  const kindAccounts =
    hostKind === "fide" ? [] : accounts.filter((account) => account.hostKind === hostKind);

  const chosenAccountId = hostKind === "fide" ? undefined : selectedAccountByKind[hostKind];
  const selectedAccount =
    hostKind === "fide"
      ? null
      : (kindAccounts.find((account) => account.publicId === chosenAccountId) ??
        (defaultAccount?.hostKind === hostKind ? defaultAccount : null) ??
        kindAccounts[0] ??
        null);

  const connectHostKind: CloudHostKind | null =
    hosting !== undefined &&
    hostKind !== "fide" &&
    (kindAccounts.length === 0 || addingAccountForKind === hostKind)
      ? hostKind
      : null;

  const defaultName = nextSandboxName(environments?.map((env) => env.name));
  const name = nameInput ?? defaultName;
  const trimmedName = name.trim();
  const defaultMinutes = pauseDefaults?.minutes;
  const pauseMode: CloudAutoPauseMode = pauseModeInput ?? pauseDefaults?.mode ?? "idle";
  const minutesText = minutesInput ?? (defaultMinutes !== undefined ? String(defaultMinutes) : "");

  function selectHostKind(next: HostChoice) {
    setSelectedHostKind(next);
    setAddingAccountForKind(null);
    setConnectError(null);
    setError(null);
  }

  async function handleStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hosting || busy || connectHostKind !== null) return;
    if (!trimmedName) {
      setError("Enter a sandbox name.");
      return;
    }

    let autoPauseMinutes: number | undefined;
    if (minutesInput !== null) {
      const parsed = Number(minutesInput.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
        setError("Pause after must be a whole number between 1 and 1440 minutes.");
        return;
      }
      autoPauseMinutes = parsed;
    }

    setBusy(true);
    setError(null);
    try {
      await create({
        workspacePublicId,
        name: trimmedName,
        hostingAccountId: selectedAccount?.publicId ?? null,
        accessMode,
        ...(autoPauseMinutes !== undefined ? { autoPauseMinutes } : {}),
        ...(pauseModeInput !== null ? { autoPauseMode: pauseModeInput } : {}),
        ...(hostKind === "boat" ? { boatMachineType } : {}),
      });
      toastManager.add({
        type: "success",
        title: "Sandbox requested",
        description: `${trimmedName} appears under Environments while it is created.`,
      });
      onCreated();
    } catch (cause) {
      setError(cloudErrorMessage(cause, "Could not request a sandbox. Check your connection."));
    }
    setBusy(false);
  }

  async function handleConnectHost(input: {
    readonly hostKind: CloudHostKind;
    readonly name: string;
    readonly apiKey: string;
  }) {
    setBusy(true);
    setConnectError(null);
    try {
      await connectHost({
        workspacePublicId,
        accountId: null,
        hostKind: input.hostKind,
        name: input.name,
        apiKey: input.apiKey,
      });
      setAddingAccountForKind(null);
    } catch (cause) {
      setConnectError(
        cloudErrorMessage(cause, "Could not connect hosting account. Check your key."),
      );
    }
    setBusy(false);
  }

  const selectedAccountExpired = selectedAccount?.authStatus === "expired";

  async function handleBeginBoatOAuth(accountId: string | null) {
    setBusy(true);
    setConnectError(null);
    setError(null);
    try {
      const { url } = await beginBoatOAuth({
        workspacePublicId,
        accountId,
        returnTo: "new-sandbox",
        origin: window.location.origin,
      });
      window.location.assign(url);
    } catch (cause) {
      const message = cloudErrorMessage(cause, "Could not start Sign in with Boat. Try again.");
      if (connectHostKind !== null) setConnectError(message);
      else setError(message);
      setBusy(false);
    }
  }

  const hostOptions = [
    ...(fideHostedAvailable
      ? [
          {
            kind: "fide" as const,
            label: "Fide",
            icon: <FideHostLogo className="size-4" />,
          },
        ]
      : []),
    {
      kind: "boat" as const,
      label: "Boat",
      icon: <BoatHostLogo className="size-4" />,
    },
    {
      kind: "sprites" as const,
      label: "Fly.io Sprites",
      icon: <SpritesHostLogo className="size-4" />,
    },
    {
      kind: "e2b" as const,
      label: "E2B",
      icon: <E2bHostLogo className="h-3 w-auto" />,
    },
  ];

  const selectedBoatMachine =
    BOAT_MACHINE_OPTIONS.find((option) => option.value === boatMachineType) ??
    BOAT_MACHINE_OPTIONS[1]!;

  return (
    <div className="space-y-4">
      <div>
        <span className="mb-1.5 block text-xs font-medium text-foreground">Host</span>
        <div
          className={cn(
            "grid grid-cols-2 gap-2",
            hostOptions.length === 4 ? "sm:grid-cols-4" : "sm:grid-cols-3",
          )}
        >
          {hostOptions.map((option) => {
            const selected = hostKind === option.kind;
            const selectedBoatMachine =
              BOAT_MACHINE_OPTIONS.find((option) => option.value === boatMachineType) ??
              BOAT_MACHINE_OPTIONS[1]!;

            return (
              <button
                key={option.kind}
                type="button"
                aria-pressed={selected}
                disabled={busy || (option.kind !== "fide" && hosting === undefined)}
                onClick={() => selectHostKind(option.kind)}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-50",
                  selected
                    ? "border-primary/50 bg-primary/5 text-foreground"
                    : "border-border/60 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                <span className="flex w-full items-center gap-2">
                  <span
                    className={cn(
                      "flex h-5 min-w-5 shrink-0 items-center justify-center",
                      selected ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {option.icon}
                  </span>
                  <span className="min-w-0 truncate text-xs font-medium text-foreground">
                    {option.label}
                  </span>
                </span>
                <span className="w-full truncate text-2xs text-muted-foreground">
                  {option.kind === "boat"
                    ? selectedBoatMachine.specs
                    : HOST_DEFAULT_SPECS[option.kind]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {connectHostKind !== null ? (
        <FideHostingProviderConnect
          hostKind={connectHostKind}
          boatOAuthEnabled={hosting?.boatOAuthEnabled ?? false}
          busy={busy}
          error={connectError}
          onBeginBoatOAuth={() => handleBeginBoatOAuth(null)}
          onConnect={handleConnectHost}
          onCancel={
            addingAccountForKind !== null || fideHostedAvailable
              ? () => {
                  setConnectError(null);
                  if (addingAccountForKind !== null) {
                    setAddingAccountForKind(null);
                  } else {
                    setSelectedHostKind("fide");
                  }
                }
              : undefined
          }
        />
      ) : (
        <form onSubmit={(event) => void handleStart(event)} aria-busy={busy} className="space-y-4">
          {hostKind !== "fide" && selectedAccount ? (
            <div className={cn("grid gap-3", hostKind === "boat" ? "sm:grid-cols-2" : undefined)}>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-foreground">
                  Host account
                </span>
                <Select
                  value={selectedAccount.publicId}
                  onValueChange={(value) => {
                    if (value === ADD_ACCOUNT_VALUE) {
                      setConnectError(null);
                      setAddingAccountForKind(hostKind);
                      return;
                    }
                    if (value) {
                      setSelectedAccountByKind((current) => ({ ...current, [hostKind]: value }));
                    }
                  }}
                  disabled={busy}
                >
                  <SelectTrigger aria-label="Host account">
                    <SelectValue>
                      {selectedAccount.name}
                      {selectedAccountExpired ? " (expired)" : ""}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {kindAccounts.map((account) => (
                      <SelectItem key={account.publicId} value={account.publicId}>
                        {account.name}
                        {account.authStatus === "expired"
                          ? " (expired)"
                          : hosting?.defaultAccountId === account.publicId
                            ? " (default)"
                            : ""}
                      </SelectItem>
                    ))}
                    <SelectItem value={ADD_ACCOUNT_VALUE}>
                      <span className="inline-flex items-center gap-1.5">
                        <PlusIcon aria-hidden className="size-3.5 shrink-0" />
                        <span>Add account…</span>
                      </span>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </label>
              {hostKind === "boat" ? (
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-foreground">Size</span>
                  <Select
                    value={boatMachineType}
                    onValueChange={(value) => {
                      if (value) {
                        setBoatMachineType(value as BoatMachineType);
                        setError(null);
                      }
                    }}
                    disabled={busy}
                  >
                    <SelectTrigger aria-label="Sandbox size">
                      <SelectValue>
                        {selectedBoatMachine.label} · {selectedBoatMachine.specs}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {BOAT_MACHINE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label} · {option.specs}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </label>
              ) : null}
            </div>
          ) : null}

          {selectedAccount && selectedAccountExpired ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
            >
              <span>
                Boat sign-in expired for {selectedAccount.name}. Sign in again to continue.
              </span>
              {hosting?.boatOAuthEnabled && !isElectron ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleBeginBoatOAuth(selectedAccount.publicId)}
                >
                  Sign in to Boat again
                </Button>
              ) : null}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_16.5rem]">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-foreground">Name</span>
              <Input
                value={name}
                onChange={(event) => {
                  setNameInput(event.target.value);
                  setError(null);
                }}
                maxLength={80}
                required
                disabled={busy}
                spellCheck={false}
              />
            </label>
            <div className="block">
              <label
                htmlFor="fide-sandbox-pause-after"
                className="mb-1.5 block text-xs font-medium text-foreground"
              >
                Pause after
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <InputGroup className="flex-auto w-28">
                  <InputGroupInput
                    id="fide-sandbox-pause-after"
                    type="number"
                    min={1}
                    max={1440}
                    step={1}
                    value={minutesText}
                    onChange={(event) => {
                      setMinutesInput(event.target.value);
                      setError(null);
                    }}
                    placeholder={defaultMinutes !== undefined ? String(defaultMinutes) : "60"}
                    disabled={busy}
                  />
                  <InputGroupAddon align="inline-end">min</InputGroupAddon>
                </InputGroup>
                <Select
                  value={pauseMode}
                  onValueChange={(value) => {
                    if (value === "idle" || value === "fixed") {
                      setPauseModeInput(value);
                      setError(null);
                    }
                  }}
                  disabled={busy}
                >
                  <SelectTrigger aria-label="Pause mode" className="w-36 shrink-0">
                    <SelectValue>{pauseMode === "fixed" ? "Force pause" : "When idle"}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="idle">When idle</SelectItem>
                    <SelectItem value="fixed">Force pause</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span id="fide-sandbox-access" className="text-xs font-medium text-foreground">
              Who can use this sandbox
            </span>
            <FideAccessModeCards
              labelId="fide-sandbox-access"
              value={accessMode}
              disabled={busy}
              descriptions={ACCESS_MODE_DESCRIPTIONS}
              sharedUnavailableReason={null}
              onChange={setAccessMode}
            />
            {accessMode === "shared" ? <FideSharedProviderNote subject="sandbox" /> : null}
          </div>

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            className="w-full"
            disabled={busy || !hosting || !trimmedName || selectedAccountExpired}
          >
            <PlusIcon className="size-3.5" />
            {busy ? "Starting…" : "Start sandbox"}
          </Button>
        </form>
      )}
    </div>
  );
}
