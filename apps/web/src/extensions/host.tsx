import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { Component, Suspense, useRef, type ComponentType, type ReactNode } from "react";

import type { T3ConnectAccountPageUrl } from "~/components/clerk/T3ConnectAccountPages";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { StandalonePage } from "~/components/ui/standalone-page";
import { useStableCallback } from "~/hooks/useStableCallback";
import { reportClientError } from "~/lib/clientErrorReporting";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { registeredExtensions } from "./registry";
import type {
  FrontendExtension,
  ProjectMenuContributor,
  ProjectMenuContributorComponent,
} from "./types";
import { parseQualifiedMenuAction, qualifyContributionId, qualifyMenuItems } from "./validate";

/**
 * Error boundary for wrapper providers: if an extension's Provider throws during render,
 * pass `fallbackChildren` straight through so T3's router and core UI stay mounted.
 */
export class PassthroughErrorBoundary extends Component<
  {
    readonly children: ReactNode;
    readonly fallbackChildren: ReactNode;
  },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    reportClientError("react.error_boundary", error);
  }

  override render() {
    return this.state.failed ? this.props.fallbackChildren : this.props.children;
  }
}

export function ExtensionProviders({
  extensions = registeredExtensions,
  children,
}: {
  readonly extensions?: readonly FrontendExtension[];
  readonly children: ReactNode;
}) {
  return extensions.reduceRight<ReactNode>((acc, extension) => {
    const Provider = extension.Provider;
    if (!Provider) return acc;
    return (
      <PassthroughErrorBoundary key={extension.id} fallbackChildren={acc}>
        <Provider>{acc}</Provider>
      </PassthroughErrorBoundary>
    );
  }, children);
}

export function ExtensionSidebarFooter({
  extensions = registeredExtensions,
}: {
  readonly extensions?: readonly FrontendExtension[];
}) {
  return (
    <>
      {extensions.flatMap((extension) =>
        (extension.contribute?.sidebarFooter ?? []).map(({ id, value: Contribution }) => {
          const qualifiedId = qualifyContributionId(extension.id, id);
          return (
            <RenderErrorBoundary key={qualifiedId} fallback={null}>
              <Contribution />
            </RenderErrorBoundary>
          );
        }),
      )}
    </>
  );
}

export function ExtensionProjectSettingsRows({
  group,
  extensions = registeredExtensions,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly extensions?: readonly FrontendExtension[];
}) {
  return (
    <>
      {extensions.flatMap((extension) =>
        (extension.contribute?.projectSettings ?? []).map(({ id, value: Contribution }) => {
          const qualifiedId = qualifyContributionId(extension.id, id);
          return (
            <RenderErrorBoundary key={qualifiedId} fallback={null}>
              <Contribution group={group} />
            </RenderErrorBoundary>
          );
        }),
      )}
    </>
  );
}

export function ExtensionSettingsAccount({
  Original,
  extensions = registeredExtensions,
}: {
  readonly Original: ComponentType;
  readonly extensions?: readonly FrontendExtension[];
}) {
  const owner = extensions.find((extension) => extension.replace?.settingsAccount);
  const Replacement = owner?.replace?.settingsAccount;
  if (!Replacement) return <Original />;
  return (
    <RenderErrorBoundary fallback={<Original />}>
      <Replacement Original={Original} />
    </RenderErrorBoundary>
  );
}

export function ExtensionAccountDialog({
  open,
  initialPage,
  onClose,
  onReadyChange,
  extensions = registeredExtensions,
}: {
  readonly open: boolean;
  readonly initialPage: T3ConnectAccountPageUrl;
  readonly onClose: () => void;
  readonly onReadyChange: (ready: boolean) => void;
  readonly extensions?: readonly FrontendExtension[];
}) {
  const owner = extensions.find((extension) => extension.replace?.accountDialog);
  const Dialog = owner?.replace?.accountDialog;
  if (!Dialog) return null;
  return (
    <RenderErrorBoundary resetKeys={[open, initialPage]} fallback={null}>
      <Dialog
        open={open}
        initialPage={initialPage}
        onClose={onClose}
        onReadyChange={onReadyChange}
      />
    </RenderErrorBoundary>
  );
}

export function ExtensionDeviceApprovalPage({
  extensions = registeredExtensions,
}: {
  readonly extensions?: readonly FrontendExtension[];
}) {
  const owner = extensions.find((extension) => extension.replace?.deviceApprovalPage);
  const Page = owner?.replace?.deviceApprovalPage;
  if (!Page) {
    return (
      <StandalonePage>
        <h1 className="text-xl font-semibold">Device approval unavailable</h1>
        <p className="mt-4 text-sm text-muted-foreground">
          No extension in this build handles device approval requests.
        </p>
      </StandalonePage>
    );
  }
  return (
    <RenderErrorBoundary
      fallback={
        <StandalonePage>
          <h1 className="text-xl font-semibold">Device approval unavailable</h1>
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            Could not load the device approval page. Reload or retry from the desktop app.
          </p>
        </StandalonePage>
      }
    >
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    </RenderErrorBoundary>
  );
}

interface RegisteredMenuEntry {
  readonly extensionId: string;
  readonly contributor: ProjectMenuContributor;
}

function ProjectMenuBridge({
  qualifiedId,
  extensionId,
  Contributor,
  entriesRef,
}: {
  readonly qualifiedId: string;
  readonly extensionId: string;
  readonly Contributor: ProjectMenuContributorComponent;
  readonly entriesRef: { current: Map<string, RegisteredMenuEntry> };
}) {
  const onRegister = useStableCallback((contributor: ProjectMenuContributor | null) => {
    if (contributor) {
      entriesRef.current.set(qualifiedId, { extensionId, contributor });
    } else {
      entriesRef.current.delete(qualifiedId);
    }
  });
  return <Contributor onRegister={onRegister} />;
}

/**
 * Mounts headless contributor components (each isolated in its own error boundary) and exposes
 * click-time menu building and owner-only action dispatch.
 */
export function useExtensionProjectContextMenu(
  extensions: readonly FrontendExtension[] = registeredExtensions,
): {
  readonly bridges: ReactNode;
  readonly getItems: (group: SidebarProjectSnapshot) => ContextMenuItem[];
  readonly dispatch: (group: SidebarProjectSnapshot, actionId: string | null) => boolean;
} {
  const entriesRef = useRef(new Map<string, RegisteredMenuEntry>());

  const orderedIds: string[] = [];
  const bridges = extensions.flatMap((extension) =>
    (extension.contribute?.projectMenu ?? []).map(({ id, value: Contributor }) => {
      const qualifiedId = qualifyContributionId(extension.id, id);
      orderedIds.push(qualifiedId);
      return (
        <RenderErrorBoundary key={qualifiedId} fallback={null}>
          <ProjectMenuBridge
            qualifiedId={qualifiedId}
            extensionId={extension.id}
            Contributor={Contributor}
            entriesRef={entriesRef}
          />
        </RenderErrorBoundary>
      );
    }),
  );

  const getItems = (group: SidebarProjectSnapshot): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    for (const qualifiedId of orderedIds) {
      const entry = entriesRef.current.get(qualifiedId);
      if (!entry) continue;
      try {
        const contributed = entry.contributor.getItems(group);
        if (contributed.length > 0) {
          items.push(...qualifyMenuItems(entry.extensionId, contributed));
        }
      } catch (error) {
        reportClientError("react.error_boundary", error);
      }
    }
    return items;
  };

  const dispatch = (group: SidebarProjectSnapshot, actionId: string | null): boolean => {
    const parsed = parseQualifiedMenuAction(actionId);
    if (!parsed) return false;
    let dispatched = false;
    for (const qualifiedId of orderedIds) {
      const entry = entriesRef.current.get(qualifiedId);
      if (!entry || entry.extensionId !== parsed.extensionId) continue;
      try {
        entry.contributor.onSelect(group, parsed.localId);
        dispatched = true;
      } catch (error) {
        reportClientError("react.error_boundary", error);
      }
    }
    return dispatched;
  };

  return { bridges, getItems, dispatch };
}
