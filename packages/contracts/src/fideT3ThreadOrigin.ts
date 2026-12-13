import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

export const FIDE_T3_THREAD_ORIGIN_METHOD = "fide.t3Import.threadOrigin";

export const FideT3ThreadOriginInput = Schema.Struct({ threadId: ThreadId });
export type FideT3ThreadOriginInput = typeof FideT3ThreadOriginInput.Type;
