"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	browserSupportsWebAuthn,
	browserSupportsWebAuthnAutofill,
	startAuthentication,
	WebAuthnAbortService,
} from "@simplewebauthn/browser";
import { KeyRound, Mail, ShieldCheck } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { AppSlot } from "@/plugins/app-pages";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TurnstileField } from "@/components/auth/turnstile";
import { authErrorText } from "@/lib/auth/error-messages";
import { isPasskeyCancellation } from "@/lib/auth/webauthn/browser-errors";
import {
	beginMfaSetup,
	confirmMfaSetup,
	finishPasskeyLogin,
	requestPasskeyLoginOptions,
	submitLogin,
	submitMfaCode,
	submitPasskeyLogin,
	submitPasskeyMfa,
} from "./utils";

export function LoginClient({ adding = false }: { adding?: boolean }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [turnstileReset, setTurnstileReset] = useState(0);
  // Set once the password is accepted for an account with a second factor.
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [methods, setMethods] = useState<string[]>([]);
  // Enforced-2FA setup after the grace period: QR enrolment before any session.
  const [setupToken, setSetupToken] = useState<string | null>(null);
  const [setupQrSvg, setSetupQrSvg] = useState<string | null>(null);
  const [setupSecret, setSetupSecret] = useState("");
  const [setupCodes, setSetupCodes] = useState<string[] | null>(null);
  const [setupRedirect, setSetupRedirect] = useState<string | undefined>(undefined);
  const [code, setCode] = useState("");
  const runningRef = useRef(false);
  // Set while another kind of account is being added: its app shows its own sign-in instead of this form.
  const [externalAccount, setExternalAccount] = useState(false);
  const [oidcConfig, setOidcConfig] = useState<{ enabled: boolean; providerName: string; disableLocalLogin: boolean } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oidcErr = params.get("oidcError");
    if (oidcErr) {
      setError(t("auth.ssoFailed", { error: oidcErr }));
    }
    let active = true;
    void fetch("/api/auth/oidc/config")
      .then((res) => (res.ok ? res.json() : null))
      .then((raw) => {
        const data = raw as { enabled?: boolean; providerName?: string; disableLocalLogin?: boolean } | null;
        if (!active || !data) return;
        setOidcConfig({
          enabled: !!data.enabled,
          providerName: data.providerName || "Authentik",
          disableLocalLogin: !!data.disableLocalLogin,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [t]);

  const finish = useCallback((redirect?: string) => {
    router.replace(redirect ?? "/");
    router.refresh();
  }, [router]);

  // Offer saved passkeys through the browser's credential picker. This is
  // conditional mediation: it never opens a modal on its own.
  useEffect(() => {
    let cancelled = false;
    if (!browserSupportsWebAuthn()) return;
    void (async () => {
      try {
        if (!(await browserSupportsWebAuthnAutofill())) return;
        const options = await requestPasskeyLoginOptions();
        if (cancelled || !options.options || !options.ceremonyToken) return;
        const response = await startAuthentication({
          optionsJSON: options.options as Parameters<typeof startAuthentication>[0]["optionsJSON"],
          useBrowserAutofill: true,
        });
        if (cancelled || runningRef.current) return;
        runningRef.current = true;
        setLoading(true);
        const { ok, data } = await finishPasskeyLogin(options, response);
        if (ok) finish(data.redirect);
      } catch {
        // No credential chosen, a cancelled prompt, or an unavailable
        // autofill surface is not an error on page load.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      WebAuthnAbortService.cancelCeremony();
    };
  }, [finish]);

  async function onPasskey() {
    if (!browserSupportsWebAuthn()) {
      setError(t("passkey.browserUnsupported"));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await submitPasskeyLogin();
      if (!ok) {
        setError(authErrorText(data.code, t, "passkey.loginFailed"));
        return;
      }
      finish(data.redirect);
    } catch (err) {
      setError(isPasskeyCancellation(err) ? t("authError.passkeyCancelled") : t("authError.passkeyUnavailable"));
    } finally {
      setLoading(false);
    }
  }

  async function onPasskeyMfa() {
    if (!challengeToken) return;
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await submitPasskeyMfa(challengeToken);
      if (!ok) {
        if (data.code === "passkey_expired") {
          setChallengeToken(null);
          setMethods([]);
        }
        setError(authErrorText(data.code, t, "passkey.loginFailed"));
        return;
      }
      finish(data.redirect);
    } catch (err) {
      setError(isPasskeyCancellation(err) ? t("authError.passkeyCancelled") : t("authError.passkeyUnavailable"));
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const { ok, data } = await submitLogin(new FormData(e.currentTarget));
      if (!ok) {
        setError(authErrorText(data.code, t, "auth.loginFailed"));
        setTurnstileReset((value) => value + 1);
        return;
      }
      if (data.mfaRequired && data.challengeToken) {
        setChallengeToken(data.challengeToken);
        setMethods(data.methods ?? []);
        return;
      }
      if (data.mfaSetupRequired && data.challengeToken) {
        setSetupToken(data.challengeToken);
        return;
      }
      finish(data.redirect);
    } catch (error) {
      setError(
        error instanceof DOMException && error.name === "TimeoutError"
          ? t("auth.loginTimeout")
          : t("auth.loginUnreachable"),
      );
      setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  }

  async function onSubmitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!challengeToken) return;
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await submitMfaCode(challengeToken, code);
      if (!ok) {
        if (data.code === "passkey_expired") {
          setChallengeToken(null);
          setMethods([]);
          setCode("");
        }
        setError(authErrorText(data.code, t, "auth.codeMismatch"));
        return;
      }
      finish(data.redirect);
    } catch {
      setError(t("auth.loginUnreachable"));
    } finally {
      setLoading(false);
    }
  }

  async function onBeginSetup() {
    if (!setupToken) return;
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await beginMfaSetup(setupToken);
      if (!ok || !data.challengeToken || !data.qrSvg) {
        setError(authErrorText(data.code, t, "auth.mfaSetupFailed"));
        if (data.code === "passkey_expired") setSetupToken(null);
        return;
      }
      setSetupToken(data.challengeToken);
      setSetupQrSvg(data.qrSvg);
      setSetupSecret(data.secret ?? "");
    } catch {
      setError(t("auth.loginUnreachable"));
    } finally {
      setLoading(false);
    }
  }

  async function onConfirmSetup(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!setupToken) return;
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await confirmMfaSetup(setupToken, code);
      if (!ok) {
        setError(authErrorText(data.code, t, "auth.mfaSetupFailed"));
        if (data.code === "passkey_expired") {
          setSetupToken(null);
          setSetupQrSvg(null);
        }
        return;
      }
      setSetupRedirect(data.redirect);
      setSetupCodes(data.recoveryCodes ?? []);
      setCode("");
    } catch {
      setError(t("auth.loginUnreachable"));
    } finally {
      setLoading(false);
    }
  }

  if (setupCodes) {
    return (
      <AuthShell icon={ShieldCheck} title={t("mfa.saveCodesTitle")} description={t("mfa.saveCodesDescription")}>
        <div className="space-y-5">
          <ul className="grid grid-cols-2 gap-2 rounded-xl bg-neutral-50 p-4 font-mono text-sm text-neutral-800">
            {setupCodes.map((recoveryCode) => (
              <li key={recoveryCode}>{recoveryCode}</li>
            ))}
          </ul>
          <Button type="button" className="h-11 w-full rounded-full" onClick={() => finish(setupRedirect)}>
            {t("common.done")}
          </Button>
        </div>
      </AuthShell>
    );
  }

  if (setupToken) {
    return (
      <AuthShell icon={ShieldCheck} title={t("auth.mfaSetupTitle")} description={t("auth.mfaSetupDescription")}>
        {setupQrSvg ? (
          <form onSubmit={onConfirmSetup} className="space-y-5">
            <p className="text-sm text-neutral-600">{t("auth.mfaSetupScanDescription")}</p>
            <div
              role="img"
              aria-label={t("mfa.scanTitle")}
              className="mx-auto w-48 rounded-xl border border-neutral-200 bg-white p-2"
              dangerouslySetInnerHTML={{ __html: setupQrSvg }}
            />
            <details className="text-xs text-neutral-500">
              <summary className="cursor-pointer">{t("mfa.cantScan")}</summary>
              <code className="mt-2 block break-all rounded-md bg-neutral-50 p-2 font-mono text-neutral-800">{setupSecret}</code>
            </details>
            <div className="space-y-2">
              <Label htmlFor="setup-code">{t("mfa.sixDigitCode")}</Label>
              <Input
                id="setup-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="123 456"
                required
              />
            </div>
            {error && (
              <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
                {error}
              </p>
            )}
            <Button type="submit" className="h-11 w-full rounded-full" disabled={loading}>
              {loading ? t("mfa.checking") : t("mfa.verifyAndTurnOn")}
            </Button>
          </form>
        ) : (
          <div className="space-y-5">
            {error && (
              <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
                {error}
              </p>
            )}
            <Button type="button" className="h-11 w-full rounded-full" disabled={loading} onClick={() => void onBeginSetup()}>
              {t("auth.mfaSetupStart")}
            </Button>
            <button
              type="button"
              className="w-full text-center text-sm text-neutral-500 hover:text-neutral-800"
              onClick={() => {
                setSetupToken(null);
                setError(null);
              }}
            >
              {t("auth.backToSignIn")}
            </button>
          </div>
        )}
      </AuthShell>
    );
  }

  if (challengeToken) {
    // An empty method list means the server did not say, so keep the code
    // field: it is the only method that can still work.
    const hasCodeMethods = methods.length === 0 || methods.includes("totp") || methods.includes("recovery");
    const canUsePasskey = methods.includes("passkey");
    const description = canUsePasskey
      ? hasCodeMethods
        ? t("auth.mfaPasskeyOrCodeDescription")
        : t("auth.mfaPasskeyDescription")
      : methods.length === 0 || methods.includes("recovery")
        ? t("auth.mfaDescription")
        : t("auth.mfaCodeDescription");
    const codeLabel = methods.includes("recovery") ? t("auth.codeOrRecovery") : t("auth.codeLabel");
    return (
      <AuthShell
        icon={ShieldCheck}
        title={t("auth.mfaTitle")}
        description={description}
      >
        <form onSubmit={onSubmitCode} className="space-y-5">
          {canUsePasskey && (
            <div className="space-y-4">
              <Button
                type="button"
                className="h-11 w-full rounded-full"
                disabled={loading}
                onClick={() => void onPasskeyMfa()}
              >
                <KeyRound className="h-4 w-4" />
                {t("passkey.usePasskey")}
              </Button>
              {hasCodeMethods && (
                <p className="text-center text-xs uppercase tracking-wide text-neutral-400">{t("passkey.orCode")}</p>
              )}
            </div>
          )}
          {hasCodeMethods && (
            <>
              <div className="space-y-2">
                <Label htmlFor="code">{codeLabel}</Label>
                <Input
                  id="code"
                  name="code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  placeholder={t("auth.codePlaceholder")}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "mfa-error" : undefined}
                  required={hasCodeMethods}
                />
              </div>
              <Button type="submit" className="h-11 w-full rounded-full px-6 active:scale-[0.98]" disabled={loading}>
                {loading ? t("auth.verifying") : t("auth.verify")}
              </Button>
            </>
          )}
          {error && (
            <p id="mfa-error" role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
              {error}
            </p>
          )}
          {!hasCodeMethods && (
            <p className="text-xs leading-5 text-neutral-500">{t("passkey.lostAllHint")}</p>
          )}
          <button
            type="button"
            className="w-full text-center text-sm text-neutral-500 hover:text-neutral-800"
            onClick={() => {
              setChallengeToken(null);
              setMethods([]);
              setCode("");
              setError(null);
            }}
          >
            {t("auth.backToSignIn")}
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      icon={Mail}
      title={adding ? t("auth.addAnother") : t("auth.signIn")}
      description={
        adding
          ? t("auth.addDescription")
          : t("auth.signInDescription")
      }
    >
      {adding && <AppSlot app="email-client" name="provider-picker" onExternal={setExternalAccount} />}
      {oidcConfig?.enabled && !externalAccount && (
        <div className="mb-5 space-y-3">
          <Button
            type="button"
            className="h-11 w-full rounded-full px-6 active:scale-[0.98]"
            disabled={loading}
            onClick={() => {
              window.location.assign("/api/auth/oidc/login");
            }}
          >
            <ShieldCheck className="h-4 w-4" />
            Sign in with {oidcConfig.providerName} (SSO)
          </Button>
          {!oidcConfig.disableLocalLogin && (
            <p className="text-center text-xs uppercase tracking-wide text-neutral-400">{t("passkey.or")}</p>
          )}
        </div>
      )}
      <form method="post" onSubmit={onSubmit} className="space-y-5" hidden={externalAccount || (oidcConfig?.enabled && oidcConfig.disableLocalLogin)}>
        <div className="space-y-2">
          <Label htmlFor="email">{t("auth.email")}</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username webauthn"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
            required
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="password">{t("auth.password")}</Label>
            <Link href="/forgot-password" className="text-xs font-medium text-blue-600 hover:underline">
              {t("auth.forgotPassword")}
            </Link>
          </div>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
            required
          />
        </div>
        {error && (
          <p id="login-error" role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
            {error}
          </p>
        )}
        <TurnstileField resetSignal={turnstileReset} />
        <Button
          type="submit"
          className="h-11 w-full rounded-full px-6 active:scale-[0.98]"
          disabled={loading}
        >
          {loading ? t("auth.signingIn") : t("auth.signIn")}
        </Button>
        <p className="text-center text-xs uppercase tracking-wide text-neutral-400">{t("passkey.or")}</p>
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full rounded-full"
          disabled={loading}
          onClick={() => void onPasskey()}
        >
          <KeyRound className="h-4 w-4" />
          {t("passkey.signIn")}
        </Button>
        <details className="text-center">
          <summary className="cursor-pointer list-none text-xs font-medium text-neutral-500 underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 [&::-webkit-details-marker]:hidden">
            {t("passkey.cantUse")}
          </summary>
          <p className="mt-2 rounded-2xl border border-neutral-100 bg-neutral-50/60 px-4 py-3 text-left text-xs leading-5 text-neutral-500">
            {t("passkey.lostAllHint")}
          </p>
        </details>
      </form>
    </AuthShell>
  );
}
