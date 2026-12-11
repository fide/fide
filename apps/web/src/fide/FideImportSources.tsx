import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { HistoryIcon, MessagesSquareIcon } from "lucide-react";

import type { CommandPaletteGroup } from "~/components/CommandPalette.logic";
import { Button } from "~/components/ui/button";
import { serverEnvironment } from "~/state/server";

import { useCanImport, useImportAccess } from "./FideT3ImportCard";
import { openFideImport, type ImportRequest } from "./importActions";

const sources = [
  {
    source: "t3",
    title: "T3 Code",
    description: "Import projects, thread groups and conversations",
    icon: MessagesSquareIcon,
    search: ["t3", "groups"],
  },
  {
    source: "agents",
    title: "Agent history",
    description: "Import conversations from Claude Code, Codex and Pi",
    icon: HistoryIcon,
    search: ["claude", "codex", "pi"],
  },
] as const;

export function useProjectImportAction(
  environment: { readonly environmentId: EnvironmentId; readonly label: string } | null | undefined,
) {
  const allowed = useCanImport(environment?.environmentId ?? null);
  if (!environment || !allowed) return null;
  return {
    title: "Import projects and conversations",
    description: `Review available history on ${environment.label}.`,
    label: "Import…",
    onClick: () => openFideImport({ environmentId: environment.environmentId, source: "choose" }),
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

export function FideWelcomeImports({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const { canImport, t3, query } = useImportAvailability(environmentId);
  if (!canImport) return null;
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
    </section>
  );
}
