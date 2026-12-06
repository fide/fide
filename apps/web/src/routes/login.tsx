import { createFileRoute } from "@tanstack/react-router";

import { FideLoginPage } from "../fide/FideLoginPage";

export const Route = createFileRoute("/login")({
  component: FideLoginPage,
});
