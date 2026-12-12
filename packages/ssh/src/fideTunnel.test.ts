// oxlint-disable effecttsgo/node-builtin-import -- Exercises rendered SSH launch scripts in sh.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import * as SshTunnel from "./tunnel.ts";

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-ssh-safety-"));
  tempDirs.push(dir);
  return dir;
}

describe("Fide SSH remote home and runner", () => {
  it("uses ~/.fide for server home, launch state, and runtime and names fide.work/install.sh on download failure", () => {
    const runner = SshTunnel.buildRemoteT3RunnerScript({
      archiveVersion: "0.1.16",
      releaseBaseUrl: "https://releases.fide.work/cli",
    });
    const launch = SshTunnel.buildRemoteLaunchScript({
      archiveVersion: "0.1.16",
      releaseBaseUrl: "https://releases.fide.work/cli",
    });

    expect(runner).toContain('T3_RUNTIME_DIR="$HOME/.fide/runtime/versions/$T3_ARCHIVE_VERSION"');
    expect(runner).toContain("https://fide.work/install.sh");
    expect(runner).toContain("FIDE_VERSION=");
    expect(runner).not.toContain("t3.codes/install.sh");

    expect(launch).toContain('DEFAULT_SERVER_HOME="$HOME/.fide"');
    expect(launch).toContain('STATE_DIR="$HOME/.fide/ssh-launch/$STATE_KEY"');
  });

  it("refuses a remote ~/.fide that symlinks to ~/.t3 or holds an unmarked T3 database before writing launch state", () => {
    const launch = SshTunnel.buildRemoteLaunchScript({
      archiveVersion: "0.1.16",
      releaseBaseUrl: "https://releases.fide.work/cli",
    });

    // Case 1: ~/.fide -> ~/.t3 symlink (even when ~/.t3 does not exist yet).
    const home1 = makeTempDir();
    NodeFS.symlinkSync(NodePath.join(home1, ".t3"), NodePath.join(home1, ".fide"));
    const res1 = NodeChildProcess.spawnSync("sh", ["-c", launch, "sh", "test-key"], {
      encoding: "utf8",
      env: { HOME: home1, PATH: process.env.PATH },
    });
    expect(res1.status).not.toBe(0);
    expect(res1.stderr).toContain("Refusing to use");
    expect(NodeFS.existsSync(NodePath.join(home1, ".t3"))).toBe(false);

    // Case 2: ~/.fide holds userdata/statev2.sqlite with no .fide-home marker.
    const home2 = makeTempDir();
    const dbPath = NodePath.join(home2, ".fide", "userdata", "statev2.sqlite");
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    NodeFS.writeFileSync(dbPath, "");
    const res2 = NodeChildProcess.spawnSync("sh", ["-c", launch, "sh", "test-key"], {
      encoding: "utf8",
      env: { HOME: home2, PATH: process.env.PATH },
    });
    expect(res2.status).not.toBe(0);
    expect(res2.stderr).toContain("without a Fide home marker");
    expect(NodeFS.existsSync(NodePath.join(home2, ".fide", "ssh-launch"))).toBe(false);
  });

  it("reuses a matching fide on PATH and ignores stock t3", () => {
    const root = makeTempDir();
    const bin = NodePath.join(root, "bin");
    const home = NodePath.join(root, "home");
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(home);
    // Unsupported platform so download cannot succeed; only host PATH reuse can pass.
    NodeFS.writeFileSync(
      NodePath.join(bin, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; esac\n`,
      { mode: 0o755 },
    );
    NodeFS.writeFileSync(
      NodePath.join(bin, "t3"),
      `#!/bin/sh\ncase "$1" in --version) echo "t3 v0.1.16" ;; *) echo "stock t3 $*" ;; esac\n`,
      { mode: 0o755 },
    );
    const runner = NodePath.join(root, "run-fide.sh");
    NodeFS.writeFileSync(
      runner,
      SshTunnel.buildRemoteT3RunnerScript({
        archiveVersion: "0.1.16",
        releaseBaseUrl: "https://releases.fide.work/cli",
      }),
    );

    // With only stock t3 on PATH, runner must NOT reuse it.
    const stockOnly = NodeChildProcess.spawnSync("sh", [runner, "serve"], {
      encoding: "utf8",
      env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(stockOnly.status).not.toBe(0);

    // Once matching fide is on PATH, runner reuses it.
    NodeFS.writeFileSync(
      NodePath.join(bin, "fide"),
      `#!/bin/sh\ncase "$1" in --version) echo "fide v0.1.16" ;; *) echo "host fide $*" ;; esac\n`,
      { mode: 0o755 },
    );
    const withFide = NodeChildProcess.spawnSync("sh", [runner, "serve"], {
      encoding: "utf8",
      env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(withFide.status).toBe(0);
    expect(withFide.stdout).toBe("host fide serve\n");
  });
});
