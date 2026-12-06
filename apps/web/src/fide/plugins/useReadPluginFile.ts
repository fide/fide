import type { EnvironmentId, FidePluginsReadFileInput } from "@t3tools/contracts";
import { useRef, useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";

import type { CodeViewerState } from "./FideCodeViewerDialog";
import { failureMessage, pluginCommandOptions, readPluginFileCommand } from "./pluginCommands";
import { isUnsupportedPluginRpc } from "./pluginScope";

export const UNSUPPORTED_INSPECT_TEXT =
  "This environment's server can't show files. Update Fide there to inspect them.";

/** Reads one file for the code viewer; a newer read wins over a slower earlier one. */
export function useReadPluginFile() {
  const runRead = useAtomCommand(readPluginFileCommand, pluginCommandOptions);
  const [state, setState] = useState<CodeViewerState>({ kind: "idle" });
  const latest = useRef(0);

  const read = (environmentId: EnvironmentId, input: FidePluginsReadFileInput) => {
    latest.current += 1;
    const request = latest.current;
    setState({ kind: "loading" });
    void runRead({ environmentId, input }).then((outcome) => {
      if (request !== latest.current) return;
      if (outcome._tag === "Failure") {
        setState({
          kind: "failed",
          message: isUnsupportedPluginRpc(outcome.cause)
            ? UNSUPPORTED_INSPECT_TEXT
            : failureMessage(outcome),
        });
        return;
      }
      setState({ kind: "loaded", file: outcome.value });
    });
  };

  const reset = () => {
    latest.current += 1;
    setState({ kind: "idle" });
  };

  return { state, read, reset };
}
