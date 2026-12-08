import type { AuthMcpApprovalDetails, ProjectId } from "@t3tools/contracts";
import { T, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";

export function FideOAuthScopePicker({
  details,
  scopeMode,
  selectedProjectIds,
  disabled,
  onScopeModeChange,
  onToggleProject,
}: {
  readonly details: AuthMcpApprovalDetails;
  readonly scopeMode: "all" | "selected";
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
  readonly disabled: boolean;
  readonly onScopeModeChange: (mode: "all" | "selected") => void;
  readonly onToggleProject: (projectId: ProjectId, checked: boolean) => void;
}) {
  if (details.protocol === "a2a" && details.lockedProject !== undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>
          Scoped to project{" "}
          <span className="font-medium text-foreground">
            <Var>{details.lockedProject.title}</Var>
          </span>{" "}
          via A2A.
        </T>
      </p>
    );
  }
  if (
    details.availableProjects === undefined ||
    details.availableProjects.length === 0 ||
    details.csrfToken === undefined
  ) {
    return null;
  }
  return (
    <div className="space-y-2">
      <span className="text-sm font-medium">
        <T>Project scope</T>
      </span>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant={scopeMode === "all" ? "secondary" : "outline"}
          disabled={disabled}
          onClick={() => onScopeModeChange("all")}
        >
          <T>All projects</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant={scopeMode === "selected" ? "secondary" : "outline"}
          disabled={disabled}
          onClick={() => onScopeModeChange("selected")}
        >
          <T>Selected projects</T>
        </Button>
      </div>
      {scopeMode === "selected" ? (
        <div className="flex flex-wrap gap-3 rounded-md border border-border/60 p-2.5">
          {details.availableProjects.map((project) => (
            <label key={project.id} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={selectedProjectIds.includes(project.id)}
                onCheckedChange={(checked) => onToggleProject(project.id, checked === true)}
                disabled={disabled}
              />
              <span>{project.title}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
