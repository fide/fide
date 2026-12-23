import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { ToolFilter } from "./gateway/gatewayConnections.logic";

type Filters = {
  projectEnvironment: EnvironmentId | undefined;
  projectSearch: string;
  skillSearch: string;
  skillProvider: string;
  mcpAgent: string;
  serverAppSearch: string;
  catalogSearch: string;
  appToolSearch: string;
  [key: `toolSearch:${string}`]: string;
  [key: `toolFilter:${string}`]: ToolFilter;
};

function useFilterState() {
  const [filters, setFilters] = useState<Partial<Filters>>({});
  return { filters, setFilters };
}

const Context = createContext<ReturnType<typeof useFilterState> | null>(null);

export function ToolsFilters({ children }: { children: ReactNode }) {
  const state = useFilterState();
  return <Context value={state}>{children}</Context>;
}

export function useToolsFilter<K extends keyof Filters>(key: K, initial: Filters[K]) {
  const state = useContext(Context);
  if (!state) throw new Error("Tools filters require the Tools settings page.");
  return [
    state.filters[key] ?? initial,
    (next: Filters[K]) => state.setFilters((previous) => ({ ...previous, [key]: next })),
  ] as const;
}
