import { createFileRoute } from "@tanstack/react-router";
import { FideTools } from "../fide/FideTools";

export const Route = createFileRoute("/_chat/settings/tools")({ component: FideTools });
