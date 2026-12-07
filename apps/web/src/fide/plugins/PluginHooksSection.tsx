import type { FidePluginEntry, FidePluginHookSummary } from "@t3tools/contracts";
import { useState } from "react";

import { SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useAtomCommand } from "~/state/use-atom-command";

import { approveHooksCommand, failureMessage, pluginCommandOptions } from "./pluginCommands";
import { describeHook, hooksReview } from "./pluginHooks";
import {
  isUnsupportedPluginRpc,
  unsupportedPluginsText,
  type ScopeEnvironment,
} from "./pluginScope";

/** Hooks that differ only in literal input values read the same in review, so they list once. */
const distinctHooks = (hooks: ReadonlyArray<FidePluginHookSummary>) =>
  [...new Map(hooks.map((hook) => [JSON.stringify(hook), hook] as const)).entries()].map(
    ([key, hook]) => ({ key, hook }),
  );

/** Each hook's trigger, destination, and the event fields it sends, as the user reviews them. */
export function PluginHooksList({
  hooks,
  servers,
}: {
  readonly hooks: ReadonlyArray<FidePluginHookSummary>;
  /** What each declared MCP server runs, so a hook's destination names the command or URL. */
  readonly servers: ReadonlyArray<{ readonly name: string; readonly runs?: string | undefined }>;
}) {
  return (
    <ul className="space-y-2">
      {distinctHooks(hooks).map(({ key, hook }) => {
        const described = describeHook(hook);
        const runs = servers.find((server) => server.name === hook.server)?.runs;
        return (
          <li key={key} className="space-y-0.5 rounded-lg border border-border/60 px-2.5 py-2">
            <p className="text-foreground">{described.when}</p>
            <p>
              Calls <span className="font-mono text-foreground">{described.tool}</span> on{" "}
              <span className="text-foreground">{described.server}</span>
              {runs === undefined ? null : (
                <span className="break-all font-mono text-2xs"> ({runs})</span>
              )}
            </p>
            <p>
              Sends{" "}
              {described.fields.length === 0 ? (
                "no event data"
              ) : (
                <span className="font-mono text-foreground">{described.fields.join(", ")}</span>
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** An installed plugin's hooks, with approval when they are new or changed since approved. */
export function PluginHooksSection({
  environment,
  entry,
  onApproved,
}: {
  readonly environment: ScopeEnvironment;
  readonly entry: FidePluginEntry;
  readonly onApproved: () => void;
}) {
  const [approving, setApproving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const runApprove = useAtomCommand(approveHooksCommand, pluginCommandOptions);
  if (entry.definition.status !== "ok") return null;
  const { hooks = [], mcpServers } = entry.definition;
  if (hooks.length === 0) return null;
  const review = hooksReview(entry);

  const approve = async (fingerprint: string) => {
    setApproving(true);
    setProblem(null);
    const outcome = await runApprove({
      environmentId: environment.environmentId,
      input: { name: entry.name, fingerprint },
    });
    setApproving(false);
    if (outcome._tag === "Failure") {
      setProblem(
        isUnsupportedPluginRpc(outcome.cause)
          ? unsupportedPluginsText(environment)
          : failureMessage(outcome),
      );
      return;
    }
    onApproved();
  };

  return (
    <SettingsSection
      title="Hooks"
      description="Fide calls these tools when its events happen, sending the event fields listed."
      headerAction={
        review.kind === "pending" ? (
          <Badge size="sm" variant="warning">
            {review.changed ? "Changed" : "Needs review"}
          </Badge>
        ) : (
          <Badge size="sm" variant="success">
            Approved
          </Badge>
        )
      }
    >
      <div className="space-y-3 px-3 py-3 text-muted-foreground text-xs sm:px-4">
        <PluginHooksList hooks={hooks} servers={mcpServers} />
        {review.kind === "pending" ? (
          <div className="space-y-2">
            <p role="status" className="text-warning">
              {review.changed
                ? "This plugin's hooks changed since you approved them. They do not run, and threads show a notice when one would have, until you approve them again."
                : "You have not approved these hooks, so they do not run."}
            </p>
            <Button size="xs" disabled={approving} onClick={() => void approve(review.fingerprint)}>
              {approving
                ? "Approving…"
                : review.changed
                  ? "Approve changed hooks"
                  : "Approve hooks"}
            </Button>
          </div>
        ) : null}
        {problem !== null ? (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
