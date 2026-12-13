import type { FidePluginEntry, FidePluginView } from "@t3tools/contracts";
import { requestConfirmDialog } from "~/confirmDialog";

const actions = {
  "thread.open": "Open threads in this project",
  "thread.create": "Create unsent thread drafts",
  "thread.send": "Send messages with confirmation",
  "thread.status": "Read the current run status",
  context: "Read thread, project and environment IDs, working directory and branch",
};

function describeView(plugin: string, view: FidePluginView) {
  return [
    ...("server" in view.source ? [`Load the view from ${plugin}/${view.source.server}`] : []),
    ...(view.tools ?? []).map(
      (tool) =>
        `Call ${tool.name} on ${tool.plugin ?? plugin}/${tool.connection}${view.openingTool?.name === tool.name ? " (also requested on open with confirmation)" : ""}`,
    ),
    ...(view.actions ?? []).map((action) => actions[action]),
    ...(view.csp?.connectDomains ?? []).map((domain) => `Send requests to ${domain}`),
    ...(view.csp?.resourceDomains ?? []).map((domain) => `Load scripts and assets from ${domain}`),
  ];
}

const notice =
  "These views can use the listed permissions without asking on each call. Agent and hook access stay separate.";

export function PluginViewPermissions({
  plugin,
  views,
}: {
  plugin: string;
  views: readonly FidePluginView[] | undefined;
}) {
  if (!views?.length) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">View permissions for enabled projects</p>
      <p className="text-xs text-muted-foreground">{notice}</p>
      {views.map((view) => (
        <div key={view.id} className="break-words">
          <p>{view.title}</p>
          <ul className="list-disc ps-5 text-xs text-muted-foreground">
            {describeView(plugin, view).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export async function confirmViewEnablement(entry: FidePluginEntry | undefined, projects: number) {
  if (!entry || entry.definition.status !== "ok" || !entry.definition.views?.length) return true;
  const summary = entry.definition.views
    .map((view) => [view.title, ...describeView(entry.name, view)].join("\n"))
    .join("\n\n");
  return (
    (await requestConfirmDialog(
      `Enable ${entry.name} for ${projects === 1 ? "this project" : `${projects} projects`}?\n\n${notice}\n\n${summary}`,
    )) === true
  );
}
