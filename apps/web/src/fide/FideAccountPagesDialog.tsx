import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";

export interface FideClerkCustomPage {
  readonly label: string;
  readonly url: string;
  readonly mount: (element: HTMLDivElement) => void;
  readonly unmount: () => void;
}

export interface FideOpenUserProfileProps {
  readonly __experimental_startPath?: string;
  readonly customPages?: ReadonlyArray<FideClerkCustomPage>;
}

interface AccountPagesState {
  readonly pages: ReadonlyArray<FideClerkCustomPage>;
  readonly activeUrl: string;
}

const HIDDEN_PAGE_URLS = new Set(["t3-chat"]);
const PAGE_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  "t3-connect": "Fide Connect",
};

let currentState: AccountPagesState | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AccountPagesState | null {
  return currentState;
}

export function openFideAccountPages(props?: FideOpenUserProfileProps): boolean {
  const pages = (props?.customPages ?? []).filter((page) => !HIDDEN_PAGE_URLS.has(page.url));
  if (pages.length === 0) return false;
  const requested = props?.__experimental_startPath?.replace(/^\/+/u, "");
  const active = pages.find((page) => page.url === requested) ?? pages[0]!;
  currentState = { pages, activeUrl: active.url };
  emit();
  return true;
}

function closeFideAccountPages(): void {
  if (currentState === null) return;
  currentState = null;
  emit();
}

function selectPage(url: string): void {
  if (!currentState || currentState.activeUrl === url) return;
  currentState = { ...currentState, activeUrl: url };
  emit();
}

function pageDisplayLabel(page: FideClerkCustomPage): string {
  return PAGE_LABEL_OVERRIDES[page.url] ?? page.label;
}

function CustomPageMount({ page }: { readonly page: FideClerkCustomPage }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mount = useEffectEvent((element: HTMLDivElement) => page.mount(element));
  const unmount = useEffectEvent(() => page.unmount());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts an imperative Clerk custom-page portal target once per keyed CustomPageMount instance
  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    mount(element);
    return () => {
      unmount();
    };
  }, []);

  return <div ref={hostRef} />;
}

/**
 * Hosts upstream's Clerk `openUserProfile({ customPages })` pages (such as registered relay
 * environments and mobile clients) inside a Fide dialog so offline servers can be
 * deregistered from the browser without Clerk.
 */
export function FideAccountPagesDialog() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const activePage = state?.pages.find((page) => page.url === state.activeUrl) ?? state?.pages[0];

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) closeFideAccountPages();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{activePage ? pageDisplayLabel(activePage) : "Account"}</DialogTitle>
          {state && state.pages.length > 1 ? (
            <div role="tablist" aria-label="Account sections" className="flex flex-wrap gap-1.5 pt-1">
              {state.pages.map((page) => {
                const selected = page.url === activePage?.url;
                return (
                  <Button
                    key={page.url}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    size="sm"
                    variant={selected ? "secondary" : "ghost"}
                    onClick={() => selectPage(page.url)}
                  >
                    {pageDisplayLabel(page)}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </DialogHeader>
        <DialogPanel>{activePage ? <CustomPageMount key={activePage.url} page={activePage} /> : null}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
