// @effect-diagnostics nodeBuiltinImport:off -- A standalone Node script, not server code.
// Run by uiStatusText.test.ts as `node --import <agentTextRegister.ts> uiStatusTextProbe.ts`, so
// the upstream status module loads with the rewrite the server bundle gets. Prints the status
// message a user sees for a disabled provider.
import * as Effect from "effect/Effect";

import { buildInitialPiProviderSnapshot } from "../../../../packages/provider-pi/src/server/status.ts";

type PiSettings = Parameters<typeof buildInitialPiProviderSnapshot>[0];

const snapshot = await Effect.runPromise(
  buildInitialPiProviderSnapshot({ enabled: false, customModels: [] } as unknown as PiSettings),
);
process.stdout.write(JSON.stringify({ message: snapshot.message ?? null }));
