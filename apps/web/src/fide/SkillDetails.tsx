import { useAtomValue } from "@effect/atom-react";
import { type AgentToolsSkill, type EditorId, type EnvironmentId } from "@t3tools/contracts";
import { skillFilePath } from "./skillSettings";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useProviderWorkspaceSnapshotRefresh } from "~/components/chat/useProviderWorkspaceSnapshotRefresh";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import { projectEnvironment } from "~/state/projects";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

export function SkillDetails({
  skill,
  environmentId,
  root,
  initialProvider,
  onClose,
}: {
  skill: AgentToolsSkill;
  environmentId: EnvironmentId;
  root: string | undefined;
  initialProvider: string;
  onClose: () => void;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [choice, setChoice] = useState(initialProvider);
  const instanceId = skill.providers.find((id) => id === choice) ?? skill.providers[0];
  const provider = config?.providers.find((p) => p.instanceId === instanceId);
  const cwd = root ?? config?.cwd;
  const { scanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId,
    instanceId,
    gitCwd:
      root ?? (provider?.catalogDigest !== provider?.loadedCatalogDigest ? (cwd ?? null) : null),
  });
  const snapshot = root
    ? provider?.workspaceSnapshots?.find((item) => item.cwd === root)
    : undefined;
  const catalog = root ? snapshot?.skills : provider?.skills;
  const source = catalog?.find(
    (item) => item.enabled && item.name.toLowerCase() === skill.name.toLowerCase(),
  );
  const path = source?.path;
  const filePath = path && skillFilePath(path, root);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{skill.name}</DialogTitle>
          <DialogDescription>{source?.description ?? skill.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {skill.providers.map((id) => (
                <Button
                  key={id}
                  size="sm"
                  aria-pressed={instanceId === id}
                  variant={instanceId === id ? "secondary" : "ghost"}
                  onClick={() => setChoice(id)}
                >
                  {config?.providers.find((p) => p.instanceId === id)?.displayName ?? id}
                </Button>
              ))}
            </div>
            {path && (
              <p className="break-all font-mono text-xs text-muted-foreground">
                {source.scope && <span className="me-2 font-sans">{source.scope}</span>}
                {path}
              </p>
            )}
            {filePath && cwd && config ? (
              <SkillFile
                key={filePath}
                environmentId={environmentId}
                cwd={cwd}
                path={filePath}
                editors={config.availableEditors}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {scanning ? gt`Loading…` : gt`The file is unavailable.`}
              </p>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function SkillFile({
  environmentId,
  cwd,
  path,
  editors,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  path: string;
  editors: readonly EditorId[];
}) {
  const gt = useGT();
  const m = useMessages();
  const file = useEnvironmentQuery(
    projectEnvironment.readFile({ environmentId, input: { cwd, relativePath: path } }),
  );
  const open = useOpenInPreferredEditor(environmentId, editors);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <div className="flex gap-2">
        {editors.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              const result = await open(path, { exactPath: true });
              setError(
                result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
              );
            }}
          >{gt`Open in editor`}</Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={file.isPending}
          onClick={() => file.refresh()}
        >{gt`Refresh`}</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {file.error ? (
        <p role="alert">{file.error}</p>
      ) : file.data ? (
        <>
          {file.data.truncated && <p>{gt`Preview truncated`}</p>}
          <pre className="max-h-[50vh] overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
            {file.data.contents}
          </pre>
        </>
      ) : (
        <p>{gt`Loading…`}</p>
      )}
    </>
  );
}
