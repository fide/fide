export function confirmationCode(id: string) {
  return /^[a-f0-9]{64}$/.test(id) ? (id.slice(0, 4) + "-" + id.slice(4, 8)).toUpperCase() : null;
}

export function approvalUrl(origin: string, requestId: string) {
  if (!confirmationCode(requestId)) throw new Error("Invalid Fide sign-in request.");
  const url = new URL("/connect/device", origin);
  if (url.protocol !== "https:") throw new Error("Fide sign-in requires an HTTPS origin.");
  url.searchParams.set("frontend", requestId);
  return url.href;
}
