import { Link, useMatches } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";

import {
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "~/components/WorkspaceBreadcrumb";
import {
  clearFideSettingsDetailParams,
  resolveFideSettingsDetailBackNav,
  type FideSettingsDetailBackNav,
} from "../settingsDetailNav";

/** The open settings detail view's back target; follows the committed match like the page chrome. */
export function useFideSettingsDetailBackNav(pathname: string): FideSettingsDetailBackNav | null {
  const search = useMatches({
    select: (matches) => matches.at(-1)?.search as Record<string, unknown> | undefined,
  });
  return resolveFideSettingsDetailBackNav(pathname, search ?? {});
}

function DetailListLink({
  target,
  className,
  children,
}: {
  readonly target: FideSettingsDetailBackNav;
  readonly className: string;
  readonly children: React.ReactNode;
}) {
  return (
    <Link
      to={target.to}
      search={(prev: Record<string, unknown>) =>
        clearFideSettingsDetailParams(prev, target.clearParams)
      }
      className={className}
    >
      {children}
    </Link>
  );
}

/** Replaces the settings scope sentence while a detail view is open. */
export function FideSettingsDetailBackLink({
  target,
}: {
  readonly target: FideSettingsDetailBackNav;
}) {
  return (
    <p className="px-3 text-sm sm:px-4">
      <DetailListLink
        target={target}
        className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-3.5 shrink-0" />
        {target.label}
      </DetailListLink>
    </p>
  );
}

export function FideSettingsDetailBreadcrumbTrail({
  sectionLabel,
  target,
  detailTitle,
}: {
  readonly sectionLabel: string;
  readonly target: FideSettingsDetailBackNav;
  readonly detailTitle: string;
}) {
  return (
    <>
      <WorkspaceBreadcrumbItem>
        <DetailListLink target={target} className="hover:text-foreground">
          {sectionLabel}
        </DetailListLink>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem current className="truncate">
        {detailTitle}
      </WorkspaceBreadcrumbItem>
    </>
  );
}
