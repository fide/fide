import * as NodeModule from "node:module";

import { expect } from "@effect/vitest";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  OrchestrationV2Command,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadShellJson,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts";
import * as Remote from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";

// The sync check supplies a temporary archive of the exact upstream revision.
function loadPeer(root: string) {
  const load = NodeModule.createRequire(root + "/package.json");
  const stock: typeof import("@t3tools/contracts") = load(
    "./packages/contracts/src/orchestrationV2.ts",
  );
  const remote: typeof Remote = load("./packages/shared/src/remote.ts");
  const environment: typeof import("@t3tools/contracts") = load(
    "./packages/contracts/src/environment.ts",
  );
  expect(environment.ORCHESTRATION_PROTOCOL_VERSION).toBe(ORCHESTRATION_PROTOCOL_VERSION);
  const clients = [remote, Remote];
  return {
    pairing(code: string) {
      for (const server of clients) {
        const client = server === Remote ? remote : Remote;
        const url = server.setPairingTokenOnUrl(new URL("https://fixture.invalid/pair"), code);
        expect(
          client.resolveRemotePairingTarget({ pairingUrl: url.href }).credential === code,
        ).toBe(true);
        expect(
          client.resolveRemotePairingTarget({ host: url.origin, pairingCode: code }).credential ===
            code,
        ).toBe(true);
      }
    },
    streamItem: roundTrip(OrchestrationV2ThreadStreamItem, stock.OrchestrationV2ThreadStreamItem),
    command: roundTrip(OrchestrationV2Command, stock.OrchestrationV2Command),
    thread: roundTrip(OrchestrationV2ThreadShellJson, stock.OrchestrationV2ThreadShellJson),
    message: roundTrip(OrchestrationV2TurnItemJson, stock.OrchestrationV2TurnItemJson),
  };
}
function roundTrip<A, I>(ours: Schema.Codec<A, I>, theirs: Schema.Codec<A, I>) {
  const encode = Schema.encodeSync(ours);
  const decode = Schema.decodeUnknownSync(theirs);
  const reply = Schema.encodeSync(theirs);
  const receive = Schema.decodeUnknownSync(ours);
  return (value: A) => receive(reply(decode(encode(value))));
}
export const stockPeer = process.env.FIDE_T3_STOCK_DIR
  ? loadPeer(process.env.FIDE_T3_STOCK_DIR)
  : undefined;
