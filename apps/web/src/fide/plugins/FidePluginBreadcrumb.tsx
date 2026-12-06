import { Link, useLocation } from "@tanstack/react-router";

import {
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "~/components/WorkspaceBreadcrumb";

export function useFideSelectedPluginBreadcrumb(pathname: string): string | undefined {
  return useLocation({
    select: (location) => {
      if (pathname !== "/settings/tools") return undefined;
      const candidate = (location.search as Record<string, unknown> | undefined)?.plugin;
      return typeof candidate === "string" && candidate.trim().length > 0
        ? candidate.trim()
        : undefined;
    },
  });
}

export function FidePluginBreadcrumbTrail({
  sectionLabel,
  pluginName,
}: {
  readonly sectionLabel: string;
  readonly pluginName: string;
}) {
  return (
    <>
      <WorkspaceBreadcrumbItem>
        <Link
          to="/settings/tools"
          search={(prev) => ({ ...prev, tab: undefined, plugin: undefined })}
          className="hover:text-foreground"
        >
          {sectionLabel}
        </Link>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem current className="truncate">
        {pluginName}
      </WorkspaceBreadcrumbItem>
    </>
  );
}
