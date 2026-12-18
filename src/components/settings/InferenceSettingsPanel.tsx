"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Loader2, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { notifyInferenceConsentChanged } from "@/lib/inference/inference-consent-state";
import { resolveHostedProviderIdForModeSwitch } from "@/lib/inference/hosted-provider-selection";
import { pickListedModelId } from "@/lib/inference/model-selection";
import {
  clearClientByokCredentials,
  getClientByokStatus,
  getClientInferenceMode,
  saveClientByokCredentials,
  setClientInferenceMode,
} from "@/lib/inference/credentials/client";
import {
  getClientProviderConsents,
  recordClientProviderConsent,
} from "@/lib/inference/credentials/client-consents";
import {
  readClientInferencePreferences,
  writeClientInferencePreferences,
} from "@/lib/inference/preferences/client-storage";
import {
  probeByokCredentials,
  resolveByokProviderId,
} from "@/lib/inference/credentials/create-model";
import { validateByokApiKeyFormat } from "@/lib/inference/credentials/storage";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import type { InferenceCatalogue, InferenceCatalogueProvider } from "@/types/inference";
import type {
  ByokCredentialStatus,
  ByokProviderKind,
  InferenceCredentialMode,
} from "@/types/inference-credentials";

type SavedPreferences = {
  providerId: string;
  modelId: string;
  providerConsents: Record<string, string>;
};

const BYOK_PROVIDER_OPTIONS: {
  kind: ByokProviderKind;
  label: string;
  needsBaseUrl?: boolean;
}[] = [
  { kind: "openrouter", label: "OpenRouter" },
  { kind: "chutes", label: "Chutes" },
  { kind: "openai", label: "OpenAI" },
  { kind: "anthropic", label: "Anthropic" },
  {
    kind: "openai-compatible",
    label: "OpenAI-compatible (custom base URL)",
    needsBaseUrl: true,
  },
];

export function InferenceSettingsPanel({ embedded = false }: { embedded?: boolean }) {
  const { mode: vaultMode, userId } = useVaultMode();
  const [catalogue, setCatalogue] = useState<InferenceCatalogue | null>(null);
  const [saved, setSaved] = useState<SavedPreferences | null>(null);
  const [providerId, setProviderId] = useState("openrouter");
  const [modelId, setModelId] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [inferenceMode, setInferenceMode] =
    useState<InferenceCredentialMode>("hosted");
  const [byokStatus, setByokStatus] = useState<ByokCredentialStatus | null>(null);
  const [byokProviderKind, setByokProviderKind] =
    useState<ByokProviderKind>("openai");
  const [byokBaseUrl, setByokBaseUrl] = useState("");
  const [byokModelId, setByokModelId] = useState("");
  const [byokApiKey, setByokApiKey] = useState("");
  const [byokValidating, setByokValidating] = useState(false);

  const activeProvider = useMemo(() => {
    return catalogue?.providers.find((p) => p.id === providerId) ?? null;
  }, [catalogue, providerId]);

  const models = useMemo(
    () => activeProvider?.models ?? [],
    [activeProvider],
  );
  const alreadyConsented = Boolean(
    saved?.providerConsents[
      inferenceMode === "byok"
        ? resolveByokProviderId({
            providerKind: byokProviderKind,
            providerId: byokProviderKind,
          })
        : providerId
    ],
  );
  const defaultProviderId = catalogue?.defaultProviderId ?? "openrouter";
  const needsConsent =
    inferenceMode === "byok" ||
    (activeProvider != null &&
      (vaultMode === "local" || providerId !== defaultProviderId));
  const showConsentCheckbox = needsConsent && !alreadyConsented;

  const refreshLocalByok = useCallback(() => {
    setInferenceMode(getClientInferenceMode(userId));
    setByokStatus(getClientByokStatus(userId));
  }, [userId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mode = getClientInferenceMode(userId);
      const status = getClientByokStatus(userId);
      const guestLocalOnly = isAccountlessLocalGuestUserId(userId);

      // Accountless guests never call hosted settings APIs — prefs/consents stay
      // on-device. Catalogue remains available (not gated by requireHostedUserId).
      if (guestLocalOnly) {
        const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
        const catalogueRes = await acceptanceFetch(
          "/api/inference/catalogue",
          undefined,
          userId,
        );
        const localConsents = getClientProviderConsents(userId);
        const localPrefs = readClientInferencePreferences(userId);
        const providerIdLocal =
          localPrefs?.providerId ?? status?.providerId ?? "openrouter";
        const modelIdLocal = localPrefs?.modelId ?? status?.modelId ?? "";
        setCatalogue(
          catalogueRes.ok
            ? ((await catalogueRes.json()) as InferenceCatalogue)
            : { defaultProviderId: "openrouter", providers: [] },
        );
        setSaved({
          providerId: providerIdLocal,
          modelId: modelIdLocal,
          providerConsents: localConsents,
        });
        setProviderId(providerIdLocal);
        setModelId(modelIdLocal);
        const consentProviderId = status
          ? resolveByokProviderId({
              providerKind: status.providerKind,
              providerId: status.providerId,
            })
          : providerIdLocal;
        setConsentChecked(Boolean(localConsents[consentProviderId]));
        setInferenceMode(mode);
        setByokStatus(status);
        if (status) {
          setByokProviderKind(status.providerKind);
          setByokBaseUrl(status.baseUrl ?? "");
          setByokModelId(status.modelId);
        }
        return;
      }

      const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
      const [catalogueRes, prefsRes] = await Promise.all([
        acceptanceFetch("/api/inference/catalogue", undefined, userId),
        acceptanceFetch("/api/settings/inference", undefined, userId),
      ]);

      if (!catalogueRes.ok || !prefsRes.ok) {
        // Local vault without guest id (e.g. offline Clerk): still surface BYOK
        // when hosted settings APIs are unavailable. Never pre-tick consent.
        if (vaultMode === "local") {
          const localConsents = getClientProviderConsents(userId);
          const localPrefs = readClientInferencePreferences(userId);
          setCatalogue({
            defaultProviderId: "openrouter",
            providers: [],
          });
          setSaved({
            providerId:
              localPrefs?.providerId ?? status?.providerId ?? "openrouter",
            modelId: localPrefs?.modelId ?? status?.modelId ?? "",
            providerConsents: localConsents,
          });
          setProviderId(
            localPrefs?.providerId ?? status?.providerId ?? "openrouter",
          );
          setModelId(localPrefs?.modelId ?? status?.modelId ?? "");
          const consentProviderId = status
            ? resolveByokProviderId({
                providerKind: status.providerKind,
                providerId: status.providerId,
              })
            : "openrouter";
          setConsentChecked(Boolean(localConsents[consentProviderId]));
          setInferenceMode(mode);
          setByokStatus(status);
          if (status) {
            setByokProviderKind(status.providerKind);
            setByokBaseUrl(status.baseUrl ?? "");
            setByokModelId(status.modelId);
          }
          return;
        }
        throw new Error("Unable to load inference settings.");
      }

      const catalogueJson = (await catalogueRes.json()) as InferenceCatalogue;
      const prefsJson = (await prefsRes.json()) as SavedPreferences & {
        defaultModelId?: string;
      };

      const localConsents = getClientProviderConsents(userId);
      const mergedConsents = {
        ...localConsents,
        ...(prefsJson.providerConsents ?? {}),
      };
      const savedWithLocalConsents = {
        ...prefsJson,
        providerConsents: mergedConsents,
      };
      setCatalogue(catalogueJson);
      setSaved(savedWithLocalConsents);
      setProviderId(prefsJson.providerId);
      const providerEntry = catalogueJson.providers.find(
        (p) => p.id === prefsJson.providerId,
      );
      setModelId(
        pickListedModelId(
          providerEntry?.models ?? [],
          prefsJson.modelId,
          prefsJson.defaultModelId,
          providerEntry?.defaultModelId,
        ),
      );
      setConsentChecked(Boolean(mergedConsents[prefsJson.providerId]));

      setInferenceMode(mode);
      setByokStatus(status);
      if (status) {
        setByokProviderKind(status.providerKind);
        setByokBaseUrl(status.baseUrl ?? "");
        setByokModelId(status.modelId);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, [userId, vaultMode]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!activeProvider || inferenceMode === "byok") {
      return;
    }
    if (models.length === 0) {
      setModelId(activeProvider.defaultModelId ?? "");
      return;
    }
    if (!models.some((m) => m.id === modelId)) {
      setModelId(
        pickListedModelId(
          models,
          modelId,
          activeProvider.defaultModelId,
        ),
      );
    }
  }, [activeProvider, models, modelId, inferenceMode]);

  const onProviderChange = (nextId: string) => {
    setProviderId(nextId);
    setSuccess(null);
    const nextProvider = catalogue?.providers.find((p) => p.id === nextId);
    if (nextProvider) {
      setModelId(
        pickListedModelId(
          nextProvider.models,
          nextProvider.defaultModelId,
        ),
      );
    }
    const consented = Boolean(saved?.providerConsents[nextId]);
    setConsentChecked(consented);
  };

  const onSaveHosted = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      if (isAccountlessLocalGuestUserId(userId)) {
        if (showConsentCheckbox && !consentChecked) {
          throw new Error(
            "You must confirm that note and chat context may be sent to this provider.",
          );
        }
        if (showConsentCheckbox && consentChecked) {
          recordClientProviderConsent(providerId, userId);
        }
        writeClientInferencePreferences(userId, { providerId, modelId });
        const nextConsents = getClientProviderConsents(userId);
        setSaved({
          providerId,
          modelId,
          providerConsents: nextConsents,
        });
        setClientInferenceMode("hosted", userId);
        setInferenceMode("hosted");
        setSuccess("Inference settings saved on this device.");
        notifyInferenceConsentChanged(userId);
        refreshLocalByok();
        return;
      }

      // Authenticated / acceptance path unchanged: server enforces CONSENT_REQUIRED.
      const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
      const res = await acceptanceFetch(
        "/api/settings/inference",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            providerId,
            modelId,
            consent: showConsentCheckbox ? consentChecked : undefined,
            localVaultMode: vaultMode === "local",
            byokMode: false,
          }),
        },
        userId,
      );
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.message || data.error || "Save failed");
      }
      setSaved(data as SavedPreferences);
      setClientInferenceMode("hosted", userId);
      setInferenceMode("hosted");
      setSuccess("Hosted inference settings saved.");
      notifyInferenceConsentChanged(userId);
      refreshLocalByok();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const onSaveByok = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const providerIdForByok = resolveByokProviderId({
        providerKind: byokProviderKind,
        providerId: byokProviderKind,
      });
      const model = byokModelId.trim();
      if (!model) {
        throw new Error("Model id is required for BYOK.");
      }
      if (byokProviderKind === "openai-compatible" && !byokBaseUrl.trim()) {
        throw new Error("Base URL is required for OpenAI-compatible providers.");
      }

      let apiKey = byokApiKey.trim();
      if (!apiKey) {
        if (!byokStatus?.configured) {
          throw new Error("API key is required.");
        }
        const { loadClientByokCredentials } = await import(
          "@/lib/inference/credentials/client"
        );
        const existing = await loadClientByokCredentials(userId);
        if (!existing?.apiKey) {
          throw new Error("API key is required.");
        }
        apiKey = existing.apiKey;
      } else {
        const format = validateByokApiKeyFormat(apiKey);
        if (!format.ok) {
          throw new Error("API key is empty.");
        }
      }

      const consentProviderId = providerIdForByok;
      if (showConsentCheckbox && !consentChecked) {
        throw new Error(
          "You must confirm that note and chat context may be sent to this provider.",
        );
      }

      let nextConsents: Record<string, string>;
      if (isAccountlessLocalGuestUserId(userId)) {
        // Guests never call hosted settings — consent + prefs stay on-device.
        // BYOK secrets are never sent to settings APIs for storage.
        const consentedAt = recordClientProviderConsent(
          consentProviderId,
          userId,
        );
        writeClientInferencePreferences(userId, {
          providerId: consentProviderId,
          modelId: model,
        });
        nextConsents = {
          ...(saved?.providerConsents ?? {}),
          [consentProviderId]: consentedAt,
        };
        setSaved({
          providerId: consentProviderId,
          modelId: model,
          providerConsents: nextConsents,
        });
      } else {
        const { acceptanceFetch } = await import(
          "@/lib/acceptance/acceptance-fetch"
        );
        const res = await acceptanceFetch(
          "/api/settings/inference",
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              providerId: consentProviderId,
              modelId: model,
              consent: showConsentCheckbox ? consentChecked : true,
              localVaultMode: vaultMode === "local",
              byokMode: true,
            }),
          },
          userId,
        );
        const data = (await res.json().catch(() => ({}))) as SavedPreferences & {
          message?: string;
          error?: string;
        };

        // Never swallow CONSENT_REQUIRED or fabricate consent on a failed save.
        const settingsUnavailable =
          vaultMode === "local" && (res.status === 401 || res.status === 503);
        if (!res.ok && !settingsUnavailable) {
          throw new Error(data.message || data.error || "Save failed");
        }

        if (res.ok) {
          nextConsents = data.providerConsents ?? saved?.providerConsents ?? {};
          setSaved(data);
          if (nextConsents[consentProviderId]) {
            recordClientProviderConsent(
              consentProviderId,
              userId,
              nextConsents[consentProviderId]!,
            );
          }
        } else {
          // Settings API unavailable in local mode — persist consent only when
          // the user explicitly checked the box (already enforced above).
          const consentedAt = recordClientProviderConsent(
            consentProviderId,
            userId,
          );
          nextConsents = {
            ...(saved?.providerConsents ?? {}),
            [consentProviderId]: consentedAt,
          };
          setSaved({
            providerId: consentProviderId,
            modelId: model,
            providerConsents: nextConsents,
          });
        }
      }

      const status = await saveClientByokCredentials(
        {
          providerKind: byokProviderKind,
          providerId: providerIdForByok,
          modelId: model,
          baseUrl: byokBaseUrl.trim() || undefined,
          apiKey,
        },
        userId,
      );
      setByokStatus(status);
      setInferenceMode("byok");
      setByokApiKey("");
      setSuccess(
        `BYOK credentials saved on this device (hint …${status.keyHint}). Keys are never sent to settings APIs for storage.`,
      );
      notifyInferenceConsentChanged(userId);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const onValidateByok = async () => {
    setByokValidating(true);
    setError(null);
    setSuccess(null);
    try {
      let apiKey = byokApiKey.trim();
      if (!apiKey) {
        const { loadClientByokCredentials } = await import(
          "@/lib/inference/credentials/client"
        );
        const existing = await loadClientByokCredentials(userId);
        apiKey = existing?.apiKey?.trim() ?? "";
      }
      const format = validateByokApiKeyFormat(apiKey);
      if (!format.ok) {
        throw new Error("Enter an API key to validate.");
      }
      const result = await probeByokCredentials({
        providerKind: byokProviderKind,
        providerId: resolveByokProviderId({
          providerKind: byokProviderKind,
          providerId: byokProviderKind,
        }),
        modelId: byokModelId.trim() || "probe",
        baseUrl: byokBaseUrl.trim() || undefined,
        apiKey,
      });
      if (!result.ok) {
        throw new Error(result.error);
      }
      setSuccess("API key looks valid for this provider.");
    } catch (validateError) {
      setError(
        validateError instanceof Error ? validateError.message : "Validation failed",
      );
    } finally {
      setByokValidating(false);
    }
  };

  const onClearByok = () => {
    setError(null);
    setSuccess(null);
    clearClientByokCredentials(userId);
    setByokStatus(null);
    setByokApiKey("");
    setClientInferenceMode("hosted", userId);
    setInferenceMode("hosted");
    setSuccess("BYOK credentials cleared for this account on this device.");
    notifyInferenceConsentChanged(userId);
    refreshLocalByok();
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading inference settings…
      </div>
    );
  }

  return (
    <div
      className={
        embedded
          ? "flex w-full flex-col gap-4"
          : "mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 sm:p-6"
      }
    >
      <div>
        <h1
          className={
            embedded
              ? "font-serif text-3xl font-normal tracking-[-0.02em] text-[var(--text-strong)]"
              : "text-lg font-semibold tracking-[-0.02em] text-[var(--text-strong)]"
          }
        >
          Inference
        </h1>
        <p className={`${embedded ? "mt-2 max-w-xl text-[15px] leading-relaxed text-[var(--text-muted)]" : "mt-1 text-sm text-muted-foreground"}`}>
          Choose hosted platform inference or bring your own API key (BYOK).
          Remote providers receive vault context only after you consent below.
        </p>
      </div>

      {error ? (
        <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {success ? (
        <p className="text-sm text-[var(--text-strong)]" role="status">
          {success}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Credential mode</CardTitle>
          <CardDescription>
            Hosted mode uses server-configured keys. BYOK keeps your key in
            account-scoped encrypted storage on this device and only passes it
            through per request (never persisted on the server).
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="inference-mode"
              className="mt-1"
              checked={inferenceMode === "hosted"}
              onChange={() => {
                // UI-only until Save — avoid flipping live chat mode to hosted
                // while Save is still pending. But do not keep a BYOK-only /
                // unavailable provider id selected: Hosted Save of that id
                // fails (PROVIDER_UNAVAILABLE) and leaves client mode on byok,
                // so chat keeps sending BYOK headers to the real provider.
                setInferenceMode("hosted");
                setSuccess(null);
                if (catalogue) {
                  const nextId = resolveHostedProviderIdForModeSwitch({
                    currentProviderId: providerId,
                    catalogue,
                  });
                  if (nextId !== providerId) {
                    onProviderChange(nextId);
                  }
                }
              }}
            />
            <span>
              <span className="font-medium text-[var(--text-strong)]">Hosted</span>
              <span className="block text-muted-foreground">
                Platform OpenRouter / Chutes when the server has env keys.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="inference-mode"
              className="mt-1"
              checked={inferenceMode === "byok"}
              onChange={() => {
                setInferenceMode("byok");
                setClientInferenceMode("byok", userId);
                setSuccess(null);
                notifyInferenceConsentChanged(userId);
              }}
            />
            <span>
              <span className="font-medium text-[var(--text-strong)]">
                Bring your own key (BYOK)
              </span>
              <span className="block text-muted-foreground">
                OpenAI, Anthropic, OpenRouter, Chutes, or any OpenAI-compatible
                base URL.
              </span>
            </span>
          </label>
          {byokStatus?.configured ? (
            <p className="text-xs text-muted-foreground">
              Stored key hint …{byokStatus.keyHint} ({byokStatus.wrapMode}-wrapped)
              for {byokStatus.providerKind}.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {inferenceMode === "hosted" ? (
        <Card>
          <CardHeader>
            <CardTitle>Provider & model</CardTitle>
            <CardDescription>
              Default is OpenRouter when configured. Chutes appears when{" "}
              <code className="text-xs">CHUTES_API_KEY</code> is set on the server.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-[var(--text-strong)]">Provider</span>
              <select
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={providerId}
                onChange={(e) => onProviderChange(e.target.value)}
              >
                {(catalogue?.providers ?? []).map((provider) => (
                  <option
                    key={provider.id}
                    value={provider.id}
                    disabled={!provider.available}
                  >
                    {provider.displayName}
                    {provider.available ? "" : " (unavailable)"}
                  </option>
                ))}
              </select>
            </label>

            {activeProvider ? (
              <ProviderPrivacySummary provider={activeProvider} />
            ) : null}

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-[var(--text-strong)]">Model</span>
              <select
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                disabled={!activeProvider?.available || models.length === 0}
              >
                {models.length === 0 ? (
                  <option value={activeProvider?.defaultModelId ?? ""}>
                    {activeProvider?.defaultModelId ?? "No models listed"}
                  </option>
                ) : (
                  models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name ?? model.id}
                      {model.confidentialCompute ? " · TEE flag" : ""}
                      {model.tools === false ? " · no tools" : ""}
                    </option>
                  ))
                )}
              </select>
            </label>

            {showConsentCheckbox ? (
              <ConsentCheckbox
                checked={consentChecked}
                onChange={setConsentChecked}
              />
            ) : alreadyConsented ? (
              <p className="text-xs text-muted-foreground">
                Consent recorded {saved?.providerConsents[providerId]}.
              </p>
            ) : null}

            <div className="flex items-center gap-2">
              <Button type="button" onClick={() => void onSaveHosted()} disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving…
                  </>
                ) : (
                  "Save"
                )}
              </Button>
              <BackLink />
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Your API credentials</CardTitle>
            <CardDescription>
              Keys stay account-scoped on this device. When vault encryption is
              unlocked they are wrapped with your vault key; otherwise a
              device-bound key is used. Cleared on sign-out of the in-memory
              session; encrypted records never move to another account.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-[var(--text-strong)]">Provider</span>
              <select
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={byokProviderKind}
                onChange={(e) => {
                  setByokProviderKind(e.target.value as ByokProviderKind);
                  setConsentChecked(
                    Boolean(
                      saved?.providerConsents[
                        resolveByokProviderId({
                          providerKind: e.target.value as ByokProviderKind,
                          providerId: e.target.value,
                        })
                      ],
                    ),
                  );
                }}
              >
                {BYOK_PROVIDER_OPTIONS.map((option) => (
                  <option key={option.kind} value={option.kind}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            {BYOK_PROVIDER_OPTIONS.find((o) => o.kind === byokProviderKind)
              ?.needsBaseUrl ? (
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium text-[var(--text-strong)]">
                  Base URL
                </span>
                <input
                  className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                  value={byokBaseUrl}
                  onChange={(e) => setByokBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  autoComplete="off"
                />
              </label>
            ) : null}

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-[var(--text-strong)]">Model id</span>
              <input
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={byokModelId}
                onChange={(e) => setByokModelId(e.target.value)}
                placeholder="gpt-4o-mini"
                autoComplete="off"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-[var(--text-strong)]">API key</span>
              <input
                type="password"
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={byokApiKey}
                onChange={(e) => setByokApiKey(e.target.value)}
                placeholder={
                  byokStatus?.configured
                    ? `••••••••${byokStatus.keyHint} (enter to replace)`
                    : "sk-…"
                }
                autoComplete="off"
              />
            </label>

            {showConsentCheckbox ? (
              <ConsentCheckbox
                checked={consentChecked}
                onChange={setConsentChecked}
              />
            ) : alreadyConsented ? (
              <p className="text-xs text-muted-foreground">
                Consent recorded{" "}
                {
                  saved?.providerConsents[
                    resolveByokProviderId({
                      providerKind: byokProviderKind,
                      providerId: byokProviderKind,
                    })
                  ]
                }
                .
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={() => void onSaveByok()} disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving…
                  </>
                ) : (
                  "Save BYOK"
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void onValidateByok()}
                disabled={byokValidating}
              >
                {byokValidating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Validating…
                  </>
                ) : (
                  "Validate key"
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={onClearByok}
                disabled={!byokStatus?.configured && inferenceMode !== "byok"}
              >
                Clear / remove
              </Button>
              <BackLink />
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ConsentCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm leading-relaxed">
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        I understand that this provider receives note and chat context from the
        agent (system prompt, tool reads, and my messages) over HTTPS. Retention
        practices are <strong>unknown</strong> unless documented by the provider.
      </span>
    </label>
  );
}

function BackLink() {
  return (
    <Link
      href="/"
      className="sq-control focus-ring inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 text-[13px] text-[var(--text-strong)] shadow-[var(--shadow-control)] hover:bg-[var(--surface-hover)]"
    >
      Back to desk
    </Link>
  );
}

function ProviderPrivacySummary({ provider }: { provider: InferenceCatalogueProvider }) {
  return (
    <div className="rounded-md border border-border bg-canvas/60 p-3 text-xs leading-relaxed text-muted-foreground">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Shield className="h-3.5 w-3.5 text-[var(--text-faint)]" />
        <Badge variant="outline">{provider.privacyClass}</Badge>
        {provider.privacy.confidentialComputeVerified === false ? (
          <Badge variant="outline">TEE not verified from this app</Badge>
        ) : null}
      </div>
      <p>{provider.privacy.transportSummary}</p>
      {provider.privacy.teeDisclosure ? (
        <p className="mt-2">{provider.privacy.teeDisclosure}</p>
      ) : null}
      <p className="mt-2">
        Data retention: {provider.privacy.retention === "unknown" ? "unknown" : "see provider docs"}
        {provider.privacy.retentionSummary
          ? ` — ${provider.privacy.retentionSummary}`
          : null}
      </p>
    </div>
  );
}
