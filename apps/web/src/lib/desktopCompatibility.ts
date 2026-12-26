const databaseVersions = new Map([
  ["t3code:connection-runtime", 5],
  ["t3code:project-favicons", 2],
  ["t3code:browser-history:v1", 1],
  ["t3code:cloud-auth", 1],
  ["t3code:thread-triage-outbox", 1],
  ["t3code:voice-recordings", 1],
]);

function compatibilityError(message: string) {
  return Object.assign(new Error(message), { name: "DesktopCompatibilityError" });
}

// Run before importing main. Even opening a database can migrate the bundled UI's data.
export async function checkDesktopStorage() {
  const bridge = window.desktopBridge;
  if (!bridge) {
    if (window.location.protocol === "t3code:" || window.location.protocol === "t3code-dev:") {
      throw compatibilityError(
        "Cannot verify T3 Code without the desktop bridge. Switch to the bundled frontend.",
      );
    }
    return;
  }
  if (typeof globalThis.indexedDB?.databases !== "function") {
    throw compatibilityError(
      "This custom frontend cannot inspect desktop storage. Switch to the bundled frontend.",
    );
  }
  for (const { name, version } of await indexedDB.databases()) {
    if (!name) continue;
    const expected = databaseVersions.get(name);
    if (expected !== undefined && version !== expected) {
      throw compatibilityError(
        `This custom frontend expected ${name} version ${expected}, found ${version}. Switch to the bundled frontend before opening this profile.`,
      );
    }
  }
}
