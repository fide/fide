import * as Schema from "effect/Schema";

import type { WorkspaceConnectionKind } from "./workspaceConnections";

export interface HiddenEnvironment {
  readonly userId: string;
  readonly workspacePublicId: string;
  readonly kind: WorkspaceConnectionKind;
  /** A relay environment id, or a sandbox's public id. */
  readonly id: string;
}

const HiddenEnvironmentSchema = Schema.Struct({
  userId: Schema.String,
  workspacePublicId: Schema.String,
  kind: Schema.Literals(["relay", "sandbox"]),
  id: Schema.String,
});
const decodeHidden = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(HiddenEnvironmentSchema)),
);

export interface HiddenEnvironmentStore {
  readonly read: () => readonly HiddenEnvironment[];
  readonly write: (values: readonly HiddenEnvironment[]) => void;
}

const sameEntry = (a: HiddenEnvironment, b: HiddenEnvironment) =>
  a.userId === b.userId &&
  a.workspacePublicId === b.workspacePublicId &&
  a.kind === b.kind &&
  a.id === b.id;

/** Environments this device skips, kept per device so another browser still connects them. */
export function createHiddenEnvironments(store: HiddenEnvironmentStore) {
  return {
    has: (entry: HiddenEnvironment) => store.read().some((value) => sameEntry(value, entry)),
    list: (userId: string, workspacePublicId: string) =>
      store
        .read()
        .filter(
          (value) => value.userId === userId && value.workspacePublicId === workspacePublicId,
        ),
    hide: (entry: HiddenEnvironment) => {
      const values = store.read();
      if (values.some((value) => sameEntry(value, entry))) return;
      store.write([...values, entry]);
    },
    show: (entry: HiddenEnvironment) => {
      const values = store.read();
      const next = values.filter((value) => !sameEntry(value, entry));
      if (next.length !== values.length) store.write(next);
    },
  };
}

export type HiddenEnvironments = ReturnType<typeof createHiddenEnvironments>;

export const HIDDEN_ENVIRONMENTS_KEY = "fide:hidden-environments";

export const browserHiddenEnvironmentStore: HiddenEnvironmentStore = {
  read: () => {
    try {
      const raw = window.localStorage.getItem(HIDDEN_ENVIRONMENTS_KEY);
      return raw === null ? [] : decodeHidden(raw);
    } catch (cause) {
      throw new Error(
        `Could not read the environments hidden on this device. Allow site storage, or remove the invalid ${HIDDEN_ENVIRONMENTS_KEY} entry.`,
        { cause },
      );
    }
  },
  write: (values) => {
    window.localStorage.setItem(HIDDEN_ENVIRONMENTS_KEY, JSON.stringify(values));
  },
};
