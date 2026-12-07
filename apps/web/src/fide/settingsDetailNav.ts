/** Where a settings detail view's back link returns, and what the detail is called. */
export interface FideSettingsDetailBackNav {
  readonly label: string;
  readonly to: "/settings/tools" | "/settings/access";
  /** Search params that open the detail; clearing them returns to the list, keeping scope. */
  readonly clearParams: ReadonlyArray<string>;
  readonly detailTitle?: string | undefined;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function resolveFideSettingsDetailBackNav(
  pathname: string,
  search: Readonly<Record<string, unknown>>,
): FideSettingsDetailBackNav | null {
  const path = pathname.replace(/\/+$/, "");
  if (path === "/settings/access" && nonEmpty(search.clientProject) !== undefined) {
    return {
      label: "All Client API projects",
      to: "/settings/access",
      clearParams: ["clientProject"],
      detailTitle: undefined,
    };
  }
  return null;
}

/** `search` without the detail params, so the user's scope (`project`, `machine`, `tab`) stays. */
export function clearFideSettingsDetailParams(
  search: Readonly<Record<string, unknown>>,
  clearParams: ReadonlyArray<string>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...search };
  for (const key of clearParams) next[key] = undefined;
  return next;
}
