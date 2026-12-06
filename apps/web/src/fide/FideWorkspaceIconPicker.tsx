import type { FideWorkspaceIconPicker as FideWorkspaceIconPickerComponent } from "@fide-work/auth/react";
import { lazy, Suspense } from "react";

const ProjectIconPickerDialog = lazy(() =>
  import("~/components/settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

/** Reuses T3's project icon picker, which emits icons Fide workspaces store as-is. */
export const FideWorkspaceIconPicker: FideWorkspaceIconPickerComponent = ({
  open,
  current,
  workspaceName,
  onOpenChange,
  onSelect,
}) =>
  open ? (
    <Suspense fallback={null}>
      <ProjectIconPickerDialog
        current={current}
        projectName={workspaceName}
        title="Choose workspace icon"
        open
        onOpenChange={onOpenChange}
        onSelect={onSelect}
      />
    </Suspense>
  ) : null;
