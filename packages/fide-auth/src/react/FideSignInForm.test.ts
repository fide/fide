import { expect, it, vi } from "vite-plus/test";

import { type SignInClient, submitCredentials } from "./FideSignInForm";

function client(result: Awaited<ReturnType<SignInClient["signIn"]["email"]>> = {}) {
  return {
    signIn: { email: vi.fn(async () => result) },
    signUp: { email: vi.fn(async () => result) },
  } satisfies SignInClient;
}

const fields = { name: " Ada ", email: " ada@example.com ", password: "correct horse" };

it("signs in with the trimmed email", async () => {
  const c = client();
  expect(await submitCredentials(c, "sign-in", fields)).toEqual({ ok: true });
  expect(c.signIn.email).toHaveBeenCalledWith({
    email: "ada@example.com",
    password: "correct horse",
  });
  expect(c.signUp.email).not.toHaveBeenCalled();
});

it("signs up with name, trimmed email and password", async () => {
  const c = client();
  expect(await submitCredentials(c, "sign-up", fields)).toEqual({ ok: true });
  expect(c.signUp.email).toHaveBeenCalledWith({
    email: "ada@example.com",
    password: "correct horse",
    name: "Ada",
  });
  expect(c.signIn.email).not.toHaveBeenCalled();
});

it("rejects empty fields without calling the service", async () => {
  const c = client();
  expect(await submitCredentials(c, "sign-in", { ...fields, email: "  " })).toEqual({
    ok: false,
    message: "Enter both email and password.",
  });
  expect(await submitCredentials(c, "sign-in", { ...fields, password: "" })).toEqual({
    ok: false,
    message: "Enter both email and password.",
  });
  expect(await submitCredentials(c, "sign-up", { ...fields, name: " " })).toEqual({
    ok: false,
    message: "Enter your name.",
  });
  expect(c.signIn.email).not.toHaveBeenCalled();
  expect(c.signUp.email).not.toHaveBeenCalled();
});

it("does not require a name to sign in", async () => {
  const c = client();
  expect(await submitCredentials(c, "sign-in", { ...fields, name: "" })).toEqual({ ok: true });
});

it("reports the service's error message", async () => {
  const c = client({ error: { message: "Invalid email or password" } });
  expect(await submitCredentials(c, "sign-in", fields)).toEqual({
    ok: false,
    message: "Invalid email or password",
  });
});

it("falls back to a mode-specific message when the error has none", async () => {
  const c = client({ error: {} });
  expect(await submitCredentials(c, "sign-in", fields)).toEqual({
    ok: false,
    message: "Sign in failed. Try again.",
  });
  expect(await submitCredentials(c, "sign-up", fields)).toEqual({
    ok: false,
    message: "Sign up failed. Try again.",
  });
});

it("reports a connection hint when the call throws", async () => {
  const c = client();
  c.signIn.email.mockRejectedValueOnce(new Error("offline"));
  expect(await submitCredentials(c, "sign-in", fields)).toEqual({
    ok: false,
    message: "Could not reach the sign-in service. Please try again.",
  });
});
