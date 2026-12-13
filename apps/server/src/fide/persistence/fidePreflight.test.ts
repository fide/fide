import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { runServicePreflight } from "../../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../../cloud/serviceProtocol.ts";
import { fidePreflightBlockReason } from "./fidePreflight.ts";
import { fideMigrationManifest } from "./FideMigrations.ts";

it.layer(NodeServices.layer)("service preflight on the Fide database", (it) => {
  it.effect("blocks an unreadable, newer or renamed Fide migration history", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // statev2.sqlite is absent, so only the Fide database can block.
      const databasePath = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "fide-preflight-" }),
        "userdata",
        "statev2.sqlite",
      );
      const fidePath = path.join(path.dirname(databasePath), "fide-state.sqlite");
      const preflight = () =>
        runServicePreflight({
          databasePath,
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
          version: "9.8.7",
        });
      const reason = () => {
        const result = preflight();
        return result.status === "blocked" ? result.reason : undefined;
      };

      // No Fide database yet is a fresh install.
      expect(preflight().status).toBe("ready");

      yield* fs.makeDirectory(path.dirname(fidePath), { recursive: true });
      const db = new NodeSqlite.DatabaseSync(fidePath);
      db.exec("CREATE TABLE fide_migrations (migration_id INTEGER PRIMARY KEY, name TEXT)");
      const insert = db.prepare("INSERT INTO fide_migrations VALUES (?, ?)");
      for (const [id, name] of fideMigrationManifest) insert.run(id, name);
      expect(preflight().status).toBe("ready");

      const [headId, headName] = fideMigrationManifest.at(-1)!;
      const rename = db.prepare("UPDATE fide_migrations SET name = ? WHERE migration_id = ?");
      rename.run("ForkMigration", headId);
      expect(reason()).toContain(`${headId}_ForkMigration`);
      rename.run(headName, headId);

      const newerId = headId + 1;
      insert.run(newerId, "FromNightly");
      db.close();
      expect(reason()).toContain(`${newerId}_FromNightly`);

      yield* fs.remove(fidePath);
      yield* fs.writeFileString(fidePath, "not a database");
      expect(reason()).toContain(fidePath);

      yield* fs.remove(path.dirname(fidePath), { recursive: true });
      yield* fs.writeFileString(path.dirname(fidePath), "not a directory");
      // The shared directory blocks the main database check before Fide can inspect its own.
      expect(reason()).toContain(databasePath);
      expect(fidePreflightBlockReason(databasePath, "9.8.7")).toContain(fidePath);
    }),
  );
});
