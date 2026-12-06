import { createFileRoute } from "@tanstack/react-router";

import { FideToolsRoute } from "../fide/tools/FideToolsRoute";
import { validateToolsSearch } from "../fide/tools/toolsSettings.logic";

export const Route = createFileRoute("/_chat/settings/tools")({
  validateSearch: validateToolsSearch,
  component: FideToolsRoute,
});
