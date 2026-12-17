import { createFileRoute } from "@tanstack/react-router";
import { FideApproval } from "../fide/FideApproval";

export const Route = createFileRoute("/connect_/device")({
  component: FideApproval,
});
