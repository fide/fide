import { expect, it, vi } from "vite-plus/test";

import {
  type SignInClient,
  authCallbackErrorMessage,
  sendEmailCode,
  startSocialSignIn,
  verifyEmailCode,
} from "./FideSignInForm";

function client(result: { readonly error?: { readonly message?: string } | null } = {}) {
  return {
    signIn: {
      emailOtp: vi.fn(async () => result),
      social: vi.fn(async () => result),
    },
    emailOtp: { sendVerificationOtp: vi.fn(async () => result) },
  } satisfies SignInClient;
}

it("sends and verifies trimmed email OTP codes", async () => {
  const c = client();
  expect(await sendEmailCode(c, "  Ada@Example.com ")).toEqual({
    ok: true,
    email: "ada@example.com",
  });
  expect(c.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({
    email: "ada@example.com",
    type: "sign-in",
  });

  expect(await verifyEmailCode(c, { email: "ada@example.com", otp: " 123456 " })).toEqual({
    ok: true,
  });
  expect(c.signIn.emailOtp).toHaveBeenCalledWith({
    email: "ada@example.com",
    otp: "123456",
  });
});

it("rejects empty email or OTP without calling the service", async () => {
  const c = client();
  expect(await sendEmailCode(c, "  ")).toEqual({
    ok: false,
    message: "Enter your email address.",
  });
  expect(await verifyEmailCode(c, { email: "ada@example.com", otp: "  " })).toEqual({
    ok: false,
    message: "Enter the 6-digit code from your email.",
  });
  expect(c.emailOtp.sendVerificationOtp).not.toHaveBeenCalled();
  expect(c.signIn.emailOtp).not.toHaveBeenCalled();
});

it("explains explicit account linking when social sign-in hits account_not_linked", async () => {
  expect(authCallbackErrorMessage("?error=account_not_linked")).toMatch(
    /Sign in with your existing method, then link this one in Account settings/,
  );
  const c = client({ error: { message: "account not linked" } });
  expect(
    await startSocialSignIn(c, "google", "https://fide.work/?error=account_not_linked&ott=old"),
  ).toEqual({
    ok: false,
    message:
      "You already have a Fide account. Sign in with your existing method, then link this one in Account settings.",
  });
  expect(c.signIn.social).toHaveBeenCalledWith({
    provider: "google",
    callbackURL: "https://fide.work/",
    errorCallbackURL: "https://fide.work/",
  });
});
