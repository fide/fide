import type { FrontendExtension } from "./types";
import { validateExtensions } from "./validate";

export const registeredExtensions: readonly FrontendExtension[] = [];

if (import.meta.env.DEV) {
  validateExtensions(registeredExtensions);
}
