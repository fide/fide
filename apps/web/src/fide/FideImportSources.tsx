import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { HistoryIcon, MessagesSquareIcon } from "lucide-react";

import type { CommandPaletteGroup } from "~/components/CommandPalette.logic";
import { Button } from "~/components/ui/button";
import { serverEnvironment } from "~/state/server";

import { useImportableEnvironments, useImportAccess } from "./FideT3ImportCard";
import { openFideImport, type ImportRequest } from "./importActions";
import { MOVE_FROM_T3_DOCS_URL, shouldShowOtherMachineT3Hint } from "./t3ImportState";

const sources = [
  {
    source: "t3",
    title: "T3 Code",
    description: "Import projects, thread groups and threads",
    icon: MessagesSquareIcon,
    search: ["t3", "groups"],
  },
  {
    source: "agents",
    title: "Agent history",
    description: "Import threads from Claude Code, Codex and Pi",
    icon: HistoryIcon,
    search: ["claude", "codex", "pi"],
  },
] as const;

export function useProjectImportAction(
  environment: { readonly environmentId: EnvironmentId; readonly label: string } | null | undefined,
  connectedEnvironments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>,
) {
  const importable = useImportableEnvironments(connectedEnvironments);
  const target =
    (environment
      ? importable.find((candidate) => candidate.environmentId === environment.environmentId)
      : undefined) ??
    importable[0] ??
    null;
  if (!target) return null;
  const allowEnvironmentSwitch = importable.length > 1;
  return {
    title: "Import projects and threads",
    description: allowEnvironmentSwitch
      ? "Review available history on a connected environment."
      : `Review available history on ${target.label}.`,
    label: "Import…",
    onClick: () =>
      openFideImport({
        environmentId: target.environmentId,
        source: "choose",
        allowCustomT3Home: true,
        allowEnvironmentSwitch,
      }),
  };
}

export function useImportGroup(
  environmentId: EnvironmentId | null,
  supported: boolean,
): CommandPaletteGroup[] {
  const { canImport, t3 } = useImportAccess(environmentId, supported);
  if (!environmentId || !canImport) return [];
  return [
    {
      value: `import:${environmentId}`,
      label: "Import existing work",
      items: sources
        .filter((item) => item.source !== "t3" || t3)
        .map(({ source, title, description, icon: Icon, search }) => ({
          kind: "action",
          value: `action:import:${environmentId}:${source}`,
          searchTerms: ["import", "history", "threads", ...search],
          title,
          description,
          icon: <Icon className="size-4" />,
          run: async () => {
            openFideImport({ environmentId, source });
          },
        })),
    },
  ];
}

export function useImportAvailability(environmentId: EnvironmentId) {
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (c) => c?.environment.capabilities.fideT3Import === true,
  );
  return useImportAccess(environmentId, supported);
}

export function FideImportSources({
  t3,
  agents = true,
  choose,
}: {
  t3: boolean;
  agents?: boolean;
  choose: (source: Exclude<ImportRequest["source"], "choose">) => void;
}) {
  return (
    <div className="divide-y">
      {sources
        .filter((item) => (item.source === "t3" ? t3 : agents))
        .map(({ source, title, description, icon: Icon }) => (
          <div key={source} className="flex flex-wrap items-center gap-3 py-3">
            <Icon className="size-4 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{title}</div>
              <div className="text-xs text-muted-foreground">{description}</div>
            </div>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Choose projects from ${title}`}
              onClick={() => choose(source)}
            >
              Choose projects
            </Button>
          </div>
        ))}
    </div>
  );
}

export function FideOtherMachineT3Hint({ className }: { readonly className?: string }) {
  return (
    <p
      className={
        className ? `text-xs text-muted-foreground ${className}` : "text-xs text-muted-foreground"
      }
    >
      Moving from T3 Code on another computer? Connect Fide on that machine to import its history.{" "}
      <a
        href={MOVE_FROM_T3_DOCS_URL}
        target="_blank"
        rel="noreferrer noopener"
        className="underline underline-offset-2 hover:text-foreground"
      >
        Learn how
      </a>
    </p>
  );
}

export function FideWelcomeImports({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const { canImport, canCheckT3, t3, query } = useImportAvailability(environmentId);
  if (!canImport) return null;
  const showOtherMachineHint = shouldShowOtherMachineT3Hint({
    checked: canCheckT3,
    isSuccess: query.isSuccess,
    data: query.data,
    error: query.error,
  });
  return (
    <section className="border-b border-border/60 py-4">
      <h2 className="text-sm font-medium">Import existing work</h2>
      <p className="text-xs text-muted-foreground">
        Optional on {label}. You can also import later from Add project or Settings.
      </p>
      {query.error && (
        <p role="alert" className="text-sm text-destructive">
          {query.error}{" "}
          <Button variant="outline" size="xs" onClick={query.refresh}>
            Retry
          </Button>
        </p>
      )}
      <FideImportSources
        t3={t3}
        choose={(source) => openFideImport({ environmentId, source, welcome: true })}
      />
      {showOtherMachineHint ? <FideOtherMachineT3Hint className="pt-2" /> : null}
    </section>
  );
}
