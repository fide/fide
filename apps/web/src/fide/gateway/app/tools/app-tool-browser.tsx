// Adapted from Executor’s dashboard. See ../LICENSE.
import type { GatewayToolIndex } from "../../gatewaySchemas";
import { gatewayClient } from "../../gatewayClient";
import { AppRead, type AppRef } from "../AppRead";
import { ToolRunner } from "./tool-runner";
import { ToolSchemas } from "./tool-schema";
import { ToolBrowser } from "./tools";

export function AppToolBrowser({
  catalog,
  workspace,
  app,
  accounts,
}: AppRef & { catalog: GatewayToolIndex; accounts: readonly string[] }) {
  return (
    <ToolBrowser
      items={catalog.items}
      routers={catalog.routers}
      filterKey="appToolSearch"
      empty="No tools in this version."
    >
      {(current) => (
        <AppRead
          key={current.name}
          load={(signal) =>
            gatewayClient.appTool(workspace, app, current.name, catalog.version, signal)
          }
        >
          {(tool) =>
            tool.name !== current.name ? (
              <p role="alert">The tool definition does not match the selected tool.</p>
            ) : (
              <>
                <ToolSchemas tool={tool} />
                <ToolRunner
                  tool={tool}
                  workspace={workspace}
                  app={app}
                  version={catalog.version}
                  kind={current.readOnly === true ? "query" : "mutation"}
                  accounts={accounts}
                />
              </>
            )
          }
        </AppRead>
      )}
    </ToolBrowser>
  );
}
