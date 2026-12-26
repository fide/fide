import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ComponentType, ReactNode } from "react";
import type { T3ConnectAccountPageUrl } from "~/components/clerk/T3ConnectAccountPages";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";

export interface ExtensionContribution<T> {
  /** Unique identifier within its extension (qualified as `${extension.id}.${id}`). */
  readonly id: string;
  readonly value: T;
}

export interface ProjectMenuContributor {
  readonly getItems: (group: SidebarProjectSnapshot) => readonly ContextMenuItem[];
  readonly onSelect: (group: SidebarProjectSnapshot, actionId: string) => void;
}

export type ProjectMenuContributorComponent = ComponentType<{
  readonly onRegister: (contributor: ProjectMenuContributor | null) => void;
}>;

export interface AccountDialogReplacementProps {
  readonly open: boolean;
  readonly initialPage: T3ConnectAccountPageUrl;
  readonly onClose: () => void;
  readonly onReadyChange: (ready: boolean) => void;
}

export interface SettingsAccountReplacementProps {
  readonly Original: ComponentType;
}

export type EligibilityComponent = ComponentType<{
  readonly onChange: (eligible: boolean) => void;
}>;

export interface ToolsMcpPanelProps {
  readonly Original: ComponentType<{ readonly showScope?: boolean }>;
  readonly hash: string;
  readonly hasTabs: boolean;
  readonly navigateTab: (hash: string, state?: unknown) => void;
}

export interface ExtensionToolsMcpReplacement {
  readonly Component: ComponentType<ToolsMcpPanelProps>;
  /** First hash segments reserved by this replacement (e.g. ["servers"]). */
  readonly hashSegments?: readonly string[];
  /** Validates a full hash (without leading `#`) owned by this replacement. */
  readonly matchesHash?: (hash: string) => boolean;
  /** Reactive eligibility reporter component; when omitted, always eligible. */
  readonly Eligibility?: EligibilityComponent;
}

export interface ToolsTabRenderProps {
  readonly hash: string;
  readonly navigateTab: (hash: string, state?: unknown) => void;
}

export interface ExtensionToolsTab {
  /** Unique identifier within its extension (qualified as `${extension.id}.${id}`). */
  readonly id: string;
  readonly label: string;
  /** Single first hash segment owned by this tab (e.g. "skills", "apps", "accounts"). */
  readonly hashSegment: string;
  /** "primary" renders beside MCP servers; "extension" renders after the divider. */
  readonly group?: "primary" | "extension";
  /** Validates a full hash (without leading `#`). Defaults to exact match on `hashSegment`. */
  readonly matchesHash?: (hash: string) => boolean;
  /** Reactive visibility reporter component; when omitted, always visible. */
  readonly Eligibility?: EligibilityComponent;
  /** Optional header above the tab bar (defaults to T3's SettingsScopeSentence). */
  readonly Header?: ComponentType;
  readonly Component: ComponentType<ToolsTabRenderProps>;
}

export interface FrontendExtension {
  readonly id: string;
  /** Wraps the app tree inside AppAtomRegistryProvider (nested outermost-first). */
  readonly Provider?: ComponentType<{ readonly children: ReactNode }>;
  readonly contribute?: {
    readonly sidebarFooter?: readonly ExtensionContribution<ComponentType>[];
    readonly projectSettings?: readonly ExtensionContribution<
      ComponentType<{ readonly group: SidebarProjectSnapshot }>
    >[];
    readonly projectMenu?: readonly ExtensionContribution<ProjectMenuContributorComponent>[];
    readonly toolsWrapper?: readonly ExtensionContribution<
      ComponentType<{ readonly children: ReactNode }>
    >[];
    readonly toolsTabs?: readonly ExtensionToolsTab[];
  };
  readonly replace?: {
    readonly settingsAccount?: ComponentType<SettingsAccountReplacementProps>;
    readonly accountDialog?: ComponentType<AccountDialogReplacementProps>;
    readonly toolsMcpPanel?: ExtensionToolsMcpReplacement;
    readonly deviceApprovalPage?: ComponentType;
  };
}
