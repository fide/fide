// oxlint-disable effecttsgo/node-builtin-import -- Exercise the shell installer against a local release fixture.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const nightly = "0.1.17-nightly.20261212.12";

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("Fide installer", () => {
  it.each([
    ["", "", nightly],
    ["stable", "", "0.1.16"],
    ["stable", nightly, nightly],
    ["unknown", "", null],
    ["", "../invalid", null],
  ] as const)("resolves channel %s with pin %s", (channel, pin, expected) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-install-"));
    try {
      // Only the selected build is cached. Reject any unexpected network request.
      if (expected) {
        const target = NodePath.join(home, "runtime/versions", expected);
        NodeFS.mkdirSync(target, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(target, ".install-complete"), expected);
      }
      NodeFS.writeFileSync(
        NodePath.join(home, "curl"),
        `#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    https://*) url="$1" ;;
    -o) shift; out="$1" ;;
  esac
  shift
done
case "$url" in
  https://github.com/fide/fide/releases/download/update-feed/nightly.json) tag=v${nightly} ;;
  https://github.com/fide/fide/releases/latest) tag=v0.1.16 ;;
  *) printf 404; exit 0 ;;
esac
printf '{"tag_name": "%s"}' "$tag" > "$out"
printf 200
`,
        { mode: 0o755 },
      );
      const result = NodeChildProcess.spawnSync(
        "sh",
        [NodePath.join(import.meta.dirname, "install-fide.sh")],
        {
          encoding: "utf8",
          env: {
            HOME: home,
            PATH: `${home}:/usr/bin:/bin`,
            FIDE_HOME: home,
            FIDE_INSTALL_BIN_DIR: NodePath.join(home, "bin"),
            FIDE_NO_MODIFY_PATH: "1",
            FIDE_CHANNEL: channel,
            FIDE_VERSION: pin,
          },
        },
      );
      if (expected) {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toContain(`Installed Fide ${expected}`);
      } else {
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/invalid Fide version|FIDE_CHANNEL must be/);
      }
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });
});
