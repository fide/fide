// Adapted from Executor's dashboard app-versions and source-browser. See LICENSE.
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { gatewayClient } from "../gatewayClient";
import { AppRead, CodeBlock, Empty, type AppRef } from "./AppRead";

function VersionSource({ workspace, app, version }: AppRef & { version: string }) {
  const [path, setPath] = useState<string | null>(null);
  return (
    <AppRead load={(signal) => gatewayClient.appSource(workspace, app, version, signal)}>
      {(source) => {
        const file = source.files.find((entry) => entry.path === path) ?? source.files[0];
        return (
          <section className="min-w-0 space-y-3">
            <dl className="flex flex-wrap gap-x-8 gap-y-3 text-xs">
              <div className="flex items-center gap-2">
                <dt className="text-muted-foreground">Deployed</dt>
                <dd>{new Date(source.createdAt).toLocaleString()}</dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="text-muted-foreground">Source</dt>
                <dd>
                  {source.sourceCommit === null ? (
                    "Files"
                  ) : (
                    <code>{source.sourceCommit.slice(0, 7)}</code>
                  )}
                </dd>
              </div>
            </dl>
            <select
              className="w-full rounded-lg border bg-background p-2 text-sm"
              aria-label="Source file"
              value={file.path}
              onChange={(e) => setPath(e.target.value)}
            >
              {source.files.map((item) => (
                <option key={item.path} value={item.path}>
                  {item.path}
                </option>
              ))}
            </select>
            {file.binary ? (
              <Empty>Binary file · {file.size} bytes</Empty>
            ) : file.content !== undefined ? (
              <CodeBlock text={file.content} />
            ) : (
              <AppRead
                key={file.path}
                load={(signal) =>
                  gatewayClient.appSourceFile(workspace, app, source.id, file.path, signal)
                }
              >
                {(loaded) =>
                  loaded.content === undefined ? (
                    <Empty>Preview unavailable · {loaded.size} bytes</Empty>
                  ) : (
                    <CodeBlock text={loaded.content} />
                  )
                }
              </AppRead>
            )}
          </section>
        );
      }}
    </AppRead>
  );
}

export function AppVersions({
  workspace,
  app,
  active,
  activate,
}: AppRef & { active: string | null; activate?: ((id: string) => void) | undefined }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <AppRead load={(signal) => gatewayClient.appSection(workspace, app, "versions", signal)}>
      {(versions) => {
        const version = selected ?? active ?? versions[0]?.id;
        if (!version) return <Empty>No versions yet.</Empty>;
        return (
          <section aria-label="App versions" className="space-y-4">
            <nav
              aria-label="Version history"
              className="max-h-44 overflow-auto rounded-lg border bg-muted/15 p-2"
            >
              {versions.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === version}
                  onClick={() => {
                    setSelected(item.id);
                    setConfirm(false);
                  }}
                  className="block w-full cursor-pointer rounded-md px-3 py-2 text-left hover:bg-muted aria-pressed:bg-muted"
                >
                  <span className="flex items-center justify-between gap-3 text-sm font-medium">
                    Version {versions.length - index}
                    {item.id === active && (
                      <span className="rounded border px-1.5 py-0.5 text-xs font-normal">
                        Active
                      </span>
                    )}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {new Date(item.createdAt).toLocaleString()} · {item.fileCount} files
                  </span>
                </button>
              ))}
            </nav>
            {version !== active &&
              activate &&
              (confirm ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm">Switch this workspace to the selected version?</p>
                  <Button
                    size="sm"
                    onClick={() => {
                      setConfirm(false);
                      activate(version);
                    }}
                  >
                    Activate
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setConfirm(true)}>
                  Activate version
                </Button>
              ))}
            <VersionSource key={version} workspace={workspace} app={app} version={version} />
          </section>
        );
      }}
    </AppRead>
  );
}
