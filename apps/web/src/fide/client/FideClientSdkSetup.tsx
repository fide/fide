import { useAtomValue } from "@effect/atom-react";
import type { ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";

import { FideClientProjectPanel, type ClientPanelSurface } from "./FideClientSettings";
import { clientAccessList } from "./clientCommands";
import { selectClientProjects } from "./clientSettings.logic";

/**
 * Client SDK or A2A setup for one environment: two-column project list on the left (with live
 * enabled pills) and the selected project's configuration + Server API keys on the right.
 */
export function FideClientSdkSetup({
  environment,
  surface,
}: {
  readonly environment: EnvironmentPresentation;
  readonly surface: Exclude<ClientPanelSurface, "all">;
}) {
  const projects = selectClientProjects(useProjects(), environment.environmentId);
  const [picked, setPicked] = useState<ProjectId | null>(null);
  const accessResult = useAtomValue(
    clientAccessList({ environmentId: environment.environmentId, input: {} }),
  );
  const entriesByProject = AsyncResult.isSuccess(accessResult)
    ? new Map(accessResult.value.projects.map((entry) => [entry.projectId, entry]))
    : null;

  if (environment.connection.phase !== "connected") {
    return (
      <div className="px-6 py-5">
        <Message title={`Connect to ${environment.label} first.`} />
      </div>
    );
  }
  const target = projects.find((project) => project.projectId === picked) ?? projects[0];
  if (target === undefined) {
    return (
      <div className="px-6 py-5">
        <Message
          title="No projects"
          description={`Add a project to ${environment.label} to configure ${surface === "a2a" ? "A2A" : "the SDK"}.`}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <nav
        aria-label="Projects"
        className="flex shrink-0 flex-col border-b border-border/60 bg-background/40 px-3 py-4 sm:w-60 sm:border-r sm:border-b-0 sm:overflow-y-auto"
      >
        <div className="mb-2 flex items-center justify-between px-2">
          <span className="text-xs font-medium text-muted-foreground">Projects</span>
          <span className="text-xs text-muted-foreground tabular-nums">{projects.length}</span>
        </div>
        <div className="flex gap-1 overflow-x-auto sm:flex-col sm:overflow-x-visible">
          {projects.map((project) => {
            const selected = project.projectId === target.projectId;
            const entry = entriesByProject?.get(project.projectId);
            const active =
              surface === "a2a"
                ? entry?.enabled === true && entry.a2a !== undefined
                : entry?.enabled === true;
            return (
              <button
                key={project.projectId}
                type="button"
                aria-current={selected ? "true" : undefined}
                onClick={() => setPicked(project.projectId)}
                className={cn(
                  "flex shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:w-full",
                  selected
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <span className="min-w-0 truncate">{project.title}</span>
                {entriesByProject === null ? null : active ? (
                  <Badge variant="outline" className="shrink-0">
                    {surface === "a2a" ? "A2A" : "SDK"}
                  </Badge>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground/70">Off</span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
      <section className="flex min-h-0 flex-1 flex-col gap-5 px-6 py-5 sm:overflow-y-auto">
        <div className="min-w-0">
          <h3 className="truncate text-base font-medium text-foreground">{target.title}</h3>
          <p className="text-xs text-muted-foreground">
            {surface === "a2a"
              ? "A2A v1.0 JSON-RPC endpoint and Agent Card for this project."
              : "@fide-work/client HTTP and SSE API for this project."}
          </p>
        </div>
        <FideClientProjectPanel
          key={`${surface}:${target.projectId}`}
          environment={environment}
          target={target}
          surface={surface}
        />
      </section>
    </div>
  );
}

function Message({
  title,
  description,
}: {
  readonly title: string;
  readonly description?: string;
}) {
  return (
    <section className="space-y-1">
      <h3 className="text-base font-medium">{title}</h3>
      {description === undefined ? null : (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
    </section>
  );
}
