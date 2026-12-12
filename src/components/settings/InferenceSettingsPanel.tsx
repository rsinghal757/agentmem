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
import { pickListedModelId } from "@/lib/inference/model-selection";
import type { InferenceCatalogue, InferenceCatalogueProvider } from "@/types/inference";

type SavedPreferences = {
  providerId: string;
  modelId: string;
  providerConsents: Record<string, string>;
};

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

  const activeProvider = useMemo(() => {
    return catalogue?.providers.find((p) => p.id === providerId) ?? null;
  }, [catalogue, providerId]);

  const models = useMemo(
    () => activeProvider?.models ?? [],
    [activeProvider],
  );
  const alreadyConsented = Boolean(
    saved?.providerConsents[providerId],
  );
  const defaultProviderId = catalogue?.defaultProviderId ?? "openrouter";
  const needsConsent =
    activeProvider != null &&
    (vaultMode === "local" || providerId !== defaultProviderId);
  const showConsentCheckbox = needsConsent && !alreadyConsented;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catalogueRes, prefsRes] = await Promise.all([
        fetch("/api/inference/catalogue"),
        fetch("/api/settings/inference"),
      ]);

      if (!catalogueRes.ok || !prefsRes.ok) {
        throw new Error("Unable to load inference settings.");
      }

      const catalogueJson = (await catalogueRes.json()) as InferenceCatalogue;
      const prefsJson = (await prefsRes.json()) as SavedPreferences & {
        defaultModelId?: string;
      };

      setCatalogue(catalogueJson);
      setSaved(prefsJson);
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
      setConsentChecked(Boolean(prefsJson.providerConsents[prefsJson.providerId]));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!activeProvider) {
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
  }, [activeProvider, models, modelId]);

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

  const onSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/settings/inference", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId,
          modelId,
          consent: showConsentCheckbox ? consentChecked : undefined,
          localVaultMode: vaultMode === "local",
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.message || data.error || "Save failed");
      }
      setSaved(data as SavedPreferences);
      setSuccess("Inference settings saved.");
      notifyInferenceConsentChanged(userId);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Save failed");
    } finally {
      setSaving(false);
    }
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
          Choose which provider processes agent conversations. Remote providers
          receive vault context only after you consent below.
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
            <label className="flex items-start gap-2 text-sm leading-relaxed">
              <input
                type="checkbox"
                className="mt-1"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span>
                I understand that this provider receives note and chat context
                from the agent (system prompt, tool reads, and my messages) over
                HTTPS. Retention practices are{" "}
                <strong>unknown</strong> unless documented by the provider.
              </span>
            </label>
          ) : alreadyConsented ? (
            <p className="text-xs text-muted-foreground">
              Consent recorded {saved?.providerConsents[providerId]}.
            </p>
          ) : null}

          <div className="flex items-center gap-2">
            <Button type="button" onClick={() => void onSave()} disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving…
                </>
              ) : (
                "Save"
              )}
            </Button>
            <Link
              href="/"
              className="sq-control focus-ring inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 text-[13px] text-[var(--text-strong)] shadow-[var(--shadow-control)] hover:bg-[var(--surface-hover)]"
            >
              Back to desk
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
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