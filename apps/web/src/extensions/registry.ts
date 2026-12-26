import { fideExtension } from "~/fide/fideExtension";
import type { FrontendExtension } from "./types";
import { validateExtensions } from "./validate";

export const registeredExtensions: readonly FrontendExtension[] = [fideExtension];

if (import.meta.env.DEV) {
  validateExtensions(registeredExtensions);
}
