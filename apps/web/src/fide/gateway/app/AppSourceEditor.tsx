// Adapted from Executor’s app workspace and skill editor. See LICENSE.
import { lazy, Suspense, useImperativeHandle, useState, type Ref } from "react";
import { useBlocker } from "@tanstack/react-router";
import { CloudIcon, WrapTextIcon } from "lucide-react";
import { FileSurfaceAction } from "~/components/files/fileSurfaceChrome";
import { Badge } from "~/components/ui/badge";
import { AppOrigin } from "../CommunityCatalog";
import type { GatewayApp } from "../gatewaySchemas";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";
import { gatewayClient as client } from "../gatewayClient";
import { formatGatewayErrorSummary } from "../gatewayApps.logic";
import { AppRead, type AppRef } from "./AppRead";
import { AppAction } from "./AppActions";
import type { sections, SourceEntry } from "./appSchemas";
import { ToolsLoading } from "../../ToolsLoading";
import { sourceStatus, sourceChanged, updateSourceText } from "./appSourceDraft";

const AppSourceFile = lazy(() => import("./AppSourceFile"));
export type SourceGuard = { canLeave: () => Promise<boolean> };
type Source = typeof sections.workspace.Type;
type Props = AppRef & {
  appName: string;
  workspaceName: string;
  active: string | null;
  origin: GatewayApp["copiedFrom"];
  initialPath?: string;
  newSkill?: boolean;
  refresh: (path: string) => void;
  guard: Ref<SourceGuard>;
  wordWrap: boolean;
  toggleWrap: () => void;
};
export function SourceEditor(props: Props) {
  return (
    <AppRead load={(signal) => client.appSection(props.workspace, props.app, "workspace", signal)}>
      {(source) => <Editor {...props} source={source} />}
    </AppRead>
  );
}
function Editor({
  workspace,
  appName,
  workspaceName,
  active,
  origin,
  app,
  source,
  initialPath,
  newSkill,
  refresh,
  guard,
  wordWrap,
  toggleWrap,
}: Props & { source: Source }) {
  const [files, setFiles] = useState<readonly SourceEntry[]>(source.files);
  const [path, setPath] = useState(initialPath ?? source.files[0].path);
  const [newPath, setNewPath] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const file = files.find((item) => item.path === path);
  const [adding, setAdding] = useState(newSkill ?? false);
  const [revision, setRevision] = useState(0);
  const [releasing, setReleasing] = useState(false);
  const dirty = sourceChanged(source.files, files);
  const commit = source.revision.commit;

  const pending = busy || releasing;
  const hasDraft = dirty || !!message.trim() || !!newPath.trim();

  const name = newPath.trim();
  const target = newSkill ? `skills/${name}/SKILL.md` : name;
  const valid =
    name.length > 0 &&
    !files.some((item) => item.path === target) &&
    !target.split("/").some((part) => !part || part === "." || part === "..") &&
    (!newSkill || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name));
  const canLeave = async () =>
    !pending &&
    (!hasDraft ||
      (await ensureLocalApi().dialogs.confirm("Discard unsaved source changes?", {
        initialFocus: "cancel",
      })));
  useImperativeHandle(guard, () => ({ canLeave }));
  useBlocker({
    shouldBlockFn: async () => !(await canLeave()),
    enableBeforeUnload: () => pending || hasDraft,
  });
  const discard = async () => {
    if (!(await canLeave())) return;
    setFiles(source.files);
    setPath(source.files.find((f) => f.path === path)?.path ?? source.files[0].path);
    setRevision((n) => n + 1);
    setNewPath("");
    setMessage("");
    setAdding(false);
    setError(undefined);
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await client.commitSource(
        workspace,
        app,
        source.revision.commit,
        files,
        message.trim(),
      );
      if (result.ok) {
        toastManager.add({
          type: "success",
          title: "Changes saved to Fide. Deploy to update the running app.",
        });
        refresh(path);
      } else setError(formatGatewayErrorSummary(result.error));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not confirm the save. Check the workspace copy before retrying.",
      );
    }
    setBusy(false);
  };
  const deployment = (running: string | null) => {
    const current = running === commit;
    const label = sourceStatus(dirty, commit, active ? running : undefined);
    return (
      <>
        <Badge size="sm" variant={dirty || !current ? "warning" : "success"}>
          {label}
        </Badge>
        {source.canEdit && (
          <AppAction
            disabled={current || hasDraft || pending}
            onBusyChange={setReleasing}
            label="Deploy changes"
            confirm={`Deploy changes to ${appName}? This updates the app for everyone using it in ${workspaceName}, including their agents.`}
            request={() => client.deploySource(workspace, app, commit)}
            done={() => {
              refresh(path);
              toastManager.add({ type: "success", title: "App deployed" });
            }}
          />
        )}
      </>
    );
  };
  return (
    <section className="flex min-h-80 flex-1 flex-col gap-3">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="me-auto flex min-w-0 items-center gap-2">
            <CloudIcon className="size-4 shrink-0" aria-hidden />{" "}
            <span className="truncate">Hosted by Fide · {workspaceName}</span>
            <code className="text-xs text-muted-foreground">{commit.slice(0, 8)}</code>
          </span>
          {!source.canEdit && (
            <Badge size="sm" variant="outline">
              Read-only
            </Badge>
          )}
          {active ? (
            <AppRead
              key={active}
              load={(signal) => client.appSource(workspace, app, active, signal)}
            >
              {(version) => deployment(version.sourceCommit)}
            </AppRead>
          ) : (
            deployment(null)
          )}
        </div>
        {source.canEdit && (
          <p className="text-xs text-muted-foreground">
            Save changes to your workspace’s private copy. Deploy to update the app for everyone
            using it.
          </p>
        )}
        {origin && <AppOrigin origin={origin} />}
      </div>
      {source.canEdit && adding && (
        <div className="flex items-center gap-2">
          <Input
            aria-label={newSkill ? "Skill name" : "File path"}
            placeholder={newSkill ? "Skill name, e.g. review-issues" : "New file path"}
            value={newPath}
            disabled={pending}
            onChange={(e) => setNewPath(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!valid || pending}
            onClick={() => {
              setFiles([
                ...files,
                {
                  path: target,
                  content: newSkill
                    ? `---\nname: ${name}\ndescription: Describe when to use this skill\n---\n\n`
                    : "",
                },
              ]);
              setPath(target);
              setAdding(false);
              setNewPath("");
            }}
          >
            {newSkill ? "Add skill" : "Add file"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setAdding(false);
              setNewPath("");
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select<string>
          disabled={pending}
          value={path}
          onValueChange={(value) => {
            if (value !== null) setPath(value);
          }}
        >
          <SelectTrigger aria-label="Working file" size="sm" className="min-w-0 flex-1">
            <SelectValue>{file ? path : `${path} (missing)`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {!file && (
              <SelectItem disabled value={path}>
                {path} (missing)
              </SelectItem>
            )}
            {files.map((f) => (
              <SelectItem key={f.path} value={f.path}>
                <span className="break-all">{f.path}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {file && "content" in file && !file.encoding && (
          <FileSurfaceAction
            label={wordWrap ? "Disable word wrap" : "Enable word wrap"}
            pressed={wordWrap}
            onPress={toggleWrap}
          >
            <WrapTextIcon className="size-3.5" />
          </FileSurfaceAction>
        )}
        {source.canEdit && !adding && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setAdding(true)}>
            {newSkill ? "Add skill" : "Add file"}
          </Button>
        )}
        {source.canEdit && file && (
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={pending || files.length === 1}
            onClick={() => {
              const rest = files.filter((f) => f.path !== path);
              setFiles(rest);
              setPath(rest[0]!.path);
            }}
          >
            Delete file
          </Button>
        )}
      </div>
      {!file ? (
        <p>This file is missing from the working source.</p>
      ) : "object" in file || file.encoding ? (
        <p>Binary file · kept unchanged</p>
      ) : (
        <div
          inert={pending}
          className="flex min-h-48 flex-1 flex-col overflow-hidden rounded-lg border"
        >
          <Suspense fallback={<ToolsLoading label="Opening editor" />}>
            <AppSourceFile
              key={JSON.stringify([revision, path])}
              path={path}
              contents={file.content}
              wordWrap={wordWrap}
              editable={source.canEdit}
              onChange={(content) =>
                setFiles((current) => updateSourceText(current, path, content))
              }
            />
          </Suspense>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {source.canEdit && (
        <div className="mt-auto flex flex-wrap items-center gap-2">
          <Input
            className="min-w-32 flex-1"
            placeholder="Describe your changes"
            aria-label="Describe your changes"
            value={message}
            disabled={pending}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !hasDraft}
            onClick={() => void discard()}
          >
            Discard
          </Button>
          <Button
            size="sm"
            disabled={!dirty || pending || !message.trim() || !!newPath.trim()}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
      )}
    </section>
  );
}
