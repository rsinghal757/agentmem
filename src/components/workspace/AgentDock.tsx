"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  FileText,
  History,
  Loader2,
  Settings,
  ShieldAlert,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { Message } from "@/components/chat/Message";
import { Button } from "@/components/ui/button";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import {
  LOCAL_VAULT_AGENT_NOTICE,
  type VaultPersistenceMode,
} from "@/lib/vault/client/mode";
import { setAgentChatStreamActive } from "@/lib/agent/agent-chat-stream-lock";
import { shouldAutoSubmitLocalToolContinuation } from "@/lib/agent/local-tool-continuation";
import {
  buildAgentChatInstanceId,
  shouldApplyMountedChatCallback,
  type AgentChatRoutingTarget,
} from "@/lib/agent/agent-chat-routing";
import {
  applyMaxAgentStepsFromPayload,
  applyMaxAgentStepsFromResponse,
} from "@/lib/agent/agent-step-budget-client";
import { cn, DEFAULT_THREAD_ID } from "@/lib/utils";
import {
  collectUnsavedHistoryMessages,
  getHistoryMessageSignature,
  mapPersistedRowsToUIMessages,
  type PersistedMessageSnapshot,
} from "@/lib/chat/history-mapping";
import {
  inferenceGateFromResponse,
  type InferenceGatePayload,
} from "@/lib/inference/chat-consent";
import {
  ClientOutboundConsentRequiredError,
  createConsentGuardedFetch,
  isOutboundInferenceAllowed,
} from "@/lib/inference/client-outbound-gate";
import {
  createCheckingInferenceConsentState,
  fetchInferenceConsentState,
  INFERENCE_CONSENT_CHANGED_EVENT,
  inferenceConsentPromptGate,
  isInferenceConsentAllowed,
  outboundGateFromConsentState,
  type InferenceConsentState,
} from "@/lib/inference/inference-consent-state";
import { InferenceConsentPrompt } from "@/components/workspace/InferenceConsentPrompt";
import {
  createClientVaultToolOnToolCall,
  executeApprovedLocalVaultTool,
  type PendingWriteApproval,
  pendingWriteApprovalStorageKey,
} from "@/lib/agent/client-vault-tool-handler";
import {
  deliverLocalToolOutput,
  uiMessagesToChatInputs,
} from "@/lib/agent/deliver-local-tool-output";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { collectNotePathsUsedSinceLastUserMessage } from "@/lib/agent/collect-notes-used-from-messages";
import { reconstructPendingWriteApprovalsFromMessages } from "@/lib/agent/reconstruct-pending-write-approvals";
import { enrichMessagePartsWithToolOrigins } from "@/lib/agent/enrich-tool-origins-for-persistence";
import {
  canExecutePendingWriteApproval,
  canExecutePendingLocalToolApproval,
  makeToolCallOrigin,
  parseToolCallOrigin,
  resolveApprovedMutationExecution,
  stripToolCallOrigin,
  withToolCallOrigin,
} from "@/lib/agent/tool-call-origin";
import { useAgentSettings } from "@/hooks/useAgentSettings";
import {
  resolveLiveAgentSettings,
  resolveSettingsForAgentRequest,
} from "@/lib/agent/permissions/agent-settings-live";
import {
  collectApprovedVaultToolsAwaitingOutput,
  collectDeniedVaultToolsAwaitingOutput,
} from "@/lib/agent/local-tool-approval";
import { AgentLocalWriteApproval } from "@/components/workspace/AgentLocalWriteApproval";
import { AgentLocalToolApproval } from "@/components/workspace/AgentLocalToolApproval";
import {
  pendingLocalToolApprovalStorageKey,
  type PendingLocalToolApproval,
} from "@/lib/agent/pending-local-tool-approval";
import { reconstructPendingLocalToolApprovalsFromMessages } from "@/lib/agent/reconstruct-pending-local-tool-approvals";
import {
  customLocalApprovalApplies,
  omitThreadPendingEntries,
  reconcilePendingLocalToolApprovals,
  reconcilePendingWriteApprovals,
  resetToolCallExecutionClaims,
  hasClaimedToolCallExecution,
  tryClaimToolCallExecution,
} from "@/lib/agent/approval-reconciliation";
import { AgentNotesUsedStrip } from "@/components/workspace/AgentNotesUsedStrip";
import { deriveChatRequestVaultMode } from "@/lib/agent/derive-chat-request-vault-mode";
import { prepareChatSendOrThrow } from "@/lib/agent/prepare-chat-send";
import {
  chatRecordsToHistoryRows,
  clientClearChatMessages,
  clientCreateChatThread,
  clientListChatThreads,
  clientLoadChatMessages,
  clientSaveChatMessages,
} from "@/lib/chat/client-chat-persistence";

type ThreadSummary = {
  id: string;
  title: string;
  preview: string | null;
  updatedAt?: string;
};

const OPENERS = [
  "Pull the open questions out of my recent notes.",
  "Where does this idea already appear in my vault?",
  "Draft a short note from what we just worked through.",
];

/**
 * Owns vault/user/thread routing for the AI SDK chat instance.
 * Remounts `AgentDockChat` via React key whenever the composite chat id
 * changes so prior transports, streams, and tool callbacks cannot leak.
 */
export function AgentDock({ onClose }: { onClose?: () => void }) {
  const { vaultCacheKey } = useVaultMode();
  const [activeThreadId, setActiveThreadIdState] = useState(DEFAULT_THREAD_ID);
  const [boundVaultCacheKey, setBoundVaultCacheKey] = useState(vaultCacheKey);
  if (boundVaultCacheKey !== vaultCacheKey) {
    setBoundVaultCacheKey(vaultCacheKey);
    setActiveThreadIdState(DEFAULT_THREAD_ID);
  }

  const setActiveThreadId = useCallback((threadId: string) => {
    setActiveThreadIdState(threadId);
  }, []);

  const chatInstanceId = useMemo(
    () => buildAgentChatInstanceId(vaultCacheKey, activeThreadId),
    [vaultCacheKey, activeThreadId],
  );

  return (
    <AgentDockChat
      key={chatInstanceId}
      chatInstanceId={chatInstanceId}
      activeThreadId={activeThreadId}
      setActiveThreadId={setActiveThreadId}
      onClose={onClose}
    />
  );
}

function AgentDockChat({
  chatInstanceId,
  activeThreadId,
  setActiveThreadId,
  onClose,
}: {
  chatInstanceId: string;
  activeThreadId: string;
  setActiveThreadId: (threadId: string) => void;
  onClose?: () => void;
}) {
  const { mode: vaultMode, userId, vaultCacheKey } = useVaultMode();
  const pathname = usePathname();
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [input, setInput] = useState("");
  const [inferenceConsent, setInferenceConsent] = useState<InferenceConsentState>(
    createCheckingInferenceConsentState,
  );
  const { agentSettings } = useAgentSettings(userId);
  const agentSettingsRef = useRef(agentSettings);
  agentSettingsRef.current = agentSettings;
  const [pendingWriteApprovals, setPendingWriteApprovals] = useState<
    Record<string, PendingWriteApproval>
  >({});
  const [pendingLocalToolApprovals, setPendingLocalToolApprovals] = useState<
    Record<string, PendingLocalToolApproval>
  >({});
  const executedApprovalToolCalls = useRef<Set<string>>(new Set());
  const sessionActiveRef = useRef(true);
  const mountedRoutingRef = useRef<AgentChatRoutingTarget>({
    userId: userId ?? "",
    vaultCacheKey,
    threadId: activeThreadId,
    vaultMode,
  });
  const routingRef = useRef<AgentChatRoutingTarget>({
    userId: userId ?? "",
    vaultCacheKey,
    threadId: activeThreadId,
    vaultMode,
  });
  routingRef.current = {
    userId: userId ?? "",
    vaultCacheKey,
    threadId: activeThreadId,
    vaultMode,
  };

  const prunePendingApprovals = useCallback(
    (threadMessages: UIMessage[], threadId: string) => {
      setPendingWriteApprovals((current) =>
        reconcilePendingWriteApprovals(current, threadMessages, threadId),
      );
      setPendingLocalToolApprovals((current) =>
        reconcilePendingLocalToolApprovals(current, threadMessages, threadId),
      );
    },
    [],
  );
  const setInferenceConsentRef = useRef(setInferenceConsent);
  setInferenceConsentRef.current = setInferenceConsent;
  const inferenceGateRef = useRef<InferenceGatePayload | null>(
    outboundGateFromConsentState(inferenceConsent),
  );
  inferenceGateRef.current = outboundGateFromConsentState(inferenceConsent);
  const inferenceConsentPrompt = inferenceConsentPromptGate(inferenceConsent);

  const activeChatVaultModeRef = useRef<VaultPersistenceMode>(vaultMode);
  const activeChatSessionRef = useRef(
    makeToolCallOrigin(vaultMode, userId, vaultCacheKey),
  );

  const syncActiveChatRequestVaultMode = useCallback(
    (approvalId?: string) => {
      const routing = routingRef.current;
      const derived = deriveChatRequestVaultMode(messagesRef.current, {
        uiVaultMode: routing.vaultMode,
        pendingWriteApprovals,
        pendingLocalToolApprovals,
        approvalId,
      });
      activeChatVaultModeRef.current = derived;
      activeChatSessionRef.current = makeToolCallOrigin(
        derived,
        routing.userId,
        routing.vaultCacheKey,
      );
    },
    [pendingWriteApprovals, pendingLocalToolApprovals],
  );
  const toolCallOriginsRef = useRef(
    new Map<string, import("@/lib/agent/tool-call-origin").AgentToolCallOrigin>(),
  );

  const addToolOutputRef = useRef<
    | ((
        options:
          | {
              state?: "output-available";
              tool: string;
              toolCallId: string;
              output: unknown;
            }
          | {
              state: "output-error";
              tool: string;
              toolCallId: string;
              errorText: string;
            },
      ) => void)
    | null
  >(null);

  const messagesRef = useRef<UIMessage[]>([]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: async ({ messages: outgoingMessages, body }) => {
          const routing = routingRef.current;
          const modeForRequest = routing.vaultMode;
          activeChatVaultModeRef.current = modeForRequest;
          activeChatSessionRef.current = makeToolCallOrigin(
            modeForRequest,
            routing.userId,
            routing.vaultCacheKey,
          );
          try {
            return await prepareChatSendOrThrow({
              outgoingMessages,
              threadId: routing.threadId,
              vaultMode: modeForRequest,
              userId: routing.userId,
              vaultCacheKey: routing.vaultCacheKey,
              inferenceGate: inferenceGateRef.current,
              agentSettings: agentSettingsRef.current,
              baseBody: body as Record<string, unknown> | undefined,
              readCoreMarkdown: async (uid) =>
                (await getClientVaultStorage().read(uid, "_core.md")) || "",
              readLocalEmbeddingsEnabled: async () => {
                const { readVaultRetrievalSettings } = await import(
                  "@/lib/vault/retrieval/settings"
                );
                return readVaultRetrievalSettings().localEmbeddingsEnabled;
              },
            });
          } catch (error) {
            if (error instanceof ClientOutboundConsentRequiredError) {
              inferenceGateRef.current = error.gate;
              setInferenceConsentRef.current({
                status: "blocked",
                gate: error.gate,
              });
            }
            throw error;
          }
        },
        fetch: createConsentGuardedFetch({
          getInferenceGate: () => inferenceGateRef.current,
          fetchImpl: (async (url, init) => {
            const routingAtStart = { ...mountedRoutingRef.current };
            let nextInit = init;
            if (
              typeof url === "string"
                ? url.includes("/api/chat")
                : url instanceof URL
                  ? url.pathname.includes("/api/chat")
                  : String((url as Request).url ?? "").includes("/api/chat")
            ) {
              const { buildClientByokChatHeaders } = await import(
                "@/lib/inference/credentials/client"
              );
              const { buildAcceptanceE2EHeaders } = await import(
                "@/lib/acceptance/client-headers"
              );
              const byokHeaders = await buildClientByokChatHeaders(
                routingAtStart.userId,
              );
              const acceptanceHeaders = buildAcceptanceE2EHeaders(
                routingAtStart.userId,
              );
              const headers = new Headers(init?.headers);
              for (const [key, value] of Object.entries({
                ...byokHeaders,
                ...acceptanceHeaders,
              })) {
                headers.set(key, value);
              }
              nextInit = { ...init, headers };
            }
            const response = await fetch(url, nextInit);
            if (
              !shouldApplyMountedChatCallback({
                sessionActive: sessionActiveRef.current,
                active: routingRef.current,
                mounted: routingAtStart,
              })
            ) {
              // Drop late responses from a superseded vault/user/thread.
              return new Response(null, { status: 499, statusText: "Superseded" });
            }
            applyMaxAgentStepsFromResponse(response);
            const gate = await inferenceGateFromResponse(response);
            if (gate) {
              inferenceGateRef.current = gate;
              setInferenceConsentRef.current({ status: "blocked", gate });
            } else if (response.ok) {
              inferenceGateRef.current = null;
              {
                const { getClientInferenceMode } = await import(
                  "@/lib/inference/credentials/client"
                );
                setInferenceConsentRef.current({
                  status: "allowed",
                  inferenceMode: getClientInferenceMode(routingAtStart.userId),
                });
              }
            }
            return response;
          }) as typeof fetch,
        }),
      }),
    // chatInstanceId is stable for this mounted session (parent remounts on change).
    [],
  );

  const onLocalVaultToolCall = useMemo(
    () => {
      const mounted = { ...mountedRoutingRef.current };
      const live = () =>
        shouldApplyMountedChatCallback({
          sessionActive: sessionActiveRef.current,
          active: routingRef.current,
          mounted,
        });
      return createClientVaultToolOnToolCall({
        userId,
        vaultCacheKey,
        threadId: activeThreadId,
        getRequestVaultMode: () => activeChatVaultModeRef.current,
        getMessages: () => messagesRef.current,
        getAgentSettings: () =>
          resolveLiveAgentSettings(
            routingRef.current.userId || null,
            activeChatVaultModeRef.current,
            agentSettingsRef.current,
          ),
        onRegisterToolCallOrigin: (toolCallId, origin) => {
          if (!live()) {
            return;
          }
          toolCallOriginsRef.current.set(toolCallId, origin);
        },
        onPendingWriteApproval: (update) => {
          if (!live()) {
            return;
          }
          setPendingWriteApprovals((current) => {
            if (update.kind === "clear") {
              const key = pendingWriteApprovalStorageKey(
                update.threadId,
                update.toolCallId,
              );
              const { [key]: _removed, ...rest } = current;
              return rest;
            }
            const key = pendingWriteApprovalStorageKey(
              update.pending.threadId,
              update.pending.toolCallId,
            );
            return {
              ...current,
              [key]: update.pending,
            };
          });
        },
        onPendingLocalToolApproval: (update) => {
          if (!live()) {
            return;
          }
          setPendingLocalToolApprovals((current) => {
            if (update.kind === "clear") {
              const key = pendingLocalToolApprovalStorageKey(
                update.threadId,
                update.toolCallId,
              );
              const { [key]: _removed, ...rest } = current;
              return rest;
            }
            const key = pendingLocalToolApprovalStorageKey(
              update.pending.threadId,
              update.pending.toolCallId,
            );
            return {
              ...current,
              [key]: update.pending,
            };
          });
        },
        addToolOutput: (args) => {
          void deliverLocalToolOutput({
            live: live(),
            args,
            addToolOutput: (opts) => {
              void addToolOutputRef.current?.(opts);
            },
            stale: {
              threadId: mounted.threadId,
              messages: messagesRef.current,
              saveMessages: async (threadId, messages) => {
                await clientSaveChatMessages(
                  {
                    vaultMode: mounted.vaultMode,
                    userId: mounted.userId,
                    vaultCacheKey: mounted.vaultCacheKey,
                  },
                  threadId,
                  uiMessagesToChatInputs(messages),
                );
              },
            },
          });
        },
      });
    },
    [userId, vaultCacheKey, activeThreadId],
  );

  const sendAutomaticallyWhen = useCallback(
    ({ messages: chatMessages }: { messages: UIMessage[] }) => {
      if (!isOutboundInferenceAllowed(inferenceGateRef.current)) {
        return false;
      }
      return shouldAutoSubmitLocalToolContinuation(
        activeChatVaultModeRef.current,
        chatMessages,
      );
    },
    [],
  );

  const {
    messages,
    setMessages,
    sendMessage,
    status,
    error,
    stop,
    addToolOutput,
    addToolApprovalResponse,
  } = useChat({
    id: chatInstanceId,
    transport,
    onToolCall: onLocalVaultToolCall,
    sendAutomaticallyWhen,
  });

  addToolOutputRef.current = addToolOutput;
  messagesRef.current = messages;

  useEffect(() => {
    sessionActiveRef.current = true;
    const abortThisInstance = stop;
    return () => {
      // Strict Mode replays this cleanup/setup on the same mount. Restore
      // sessionActive on the next setup so memoized tool handlers stay live.
      sessionActiveRef.current = false;
      abortThisInstance();
      setAgentChatStreamActive(false);
    };
  }, [chatInstanceId, stop]);

  useEffect(() => {
    setAgentChatStreamActive(status === "streaming" || status === "submitted");
  }, [status]);

  useEffect(() => {
    prunePendingApprovals(messages, activeThreadId);
  }, [messages, activeThreadId, prunePendingApprovals]);

  useEffect(() => {
    if (!userId) {
      return;
    }
    const currentSession = makeToolCallOrigin(vaultMode, userId, vaultCacheKey);
    for (const invocation of collectApprovedVaultToolsAwaitingOutput(messages)) {
      if (
        executedApprovalToolCalls.current.has(invocation.toolCallId) ||
        hasClaimedToolCallExecution(invocation.toolCallId)
      ) {
        continue;
      }
      const origin =
        parseToolCallOrigin(invocation.input) ??
        toolCallOriginsRef.current.get(invocation.toolCallId) ??
        null;
      const resolution = resolveApprovedMutationExecution({
        origin,
        current: currentSession,
        toolName: invocation.toolName,
      });
      if (resolution.action === "wait_hosted") {
        continue;
      }
      if (resolution.action === "refuse") {
        if (!tryClaimToolCallExecution(invocation.toolCallId)) {
          continue;
        }
        void addToolOutput({
          state: "output-error",
          tool: invocation.toolName,
          toolCallId: invocation.toolCallId,
          errorText: resolution.reason,
        });
        continue;
      }
      const liveSettings = resolveLiveAgentSettings(
        userId,
        vaultMode,
        agentSettingsRef.current,
      );
      void executeApprovedLocalVaultTool({
        userId,
        vaultCacheKey,
        threadId: activeThreadId,
        toolCallId: invocation.toolCallId,
        toolName: invocation.toolName,
        input: stripToolCallOrigin(invocation.input),
        permissionPolicy: liveSettings.policy,
        contextDisclosure: liveSettings.contextDisclosure,
        addToolOutput: (opts) => {
          void addToolOutput(opts);
        },
      });
    }
  }, [
    messages,
    userId,
    vaultMode,
    vaultCacheKey,
    activeThreadId,
    addToolOutput,
  ]);

  useEffect(() => {
    if (status !== "streaming" && status !== "submitted") {
      return;
    }
    const session = activeChatSessionRef.current;
    for (const message of messages) {
      if (message.role !== "assistant") {
        continue;
      }
      for (const part of message.parts) {
        if (part.type.startsWith("tool-") && "toolCallId" in part) {
          const toolCallId = part.toolCallId as string;
          if (
            !parseToolCallOrigin(
              "input" in part ? (part.input as unknown) : null,
            ) &&
            !toolCallOriginsRef.current.has(toolCallId)
          ) {
            toolCallOriginsRef.current.set(toolCallId, session);
          }
        }
      }
    }
  }, [messages, status]);

  useEffect(() => {
    if (!userId || vaultMode !== "local") {
      return;
    }
    const denied = collectDeniedVaultToolsAwaitingOutput(messages);
    for (const invocation of denied) {
      if (executedApprovalToolCalls.current.has(`deny:${invocation.toolCallId}`)) {
        continue;
      }
      executedApprovalToolCalls.current.add(`deny:${invocation.toolCallId}`);
      void addToolOutput({
        state: "output-error",
        tool: invocation.toolName,
        toolCallId: invocation.toolCallId,
        errorText: "Denied by user",
      });
    }
  }, [messages, userId, vaultMode, addToolOutput]);

  const streamRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const persistedSnapshots = useRef<PersistedMessageSnapshot>(new Map());

  const isLoading = status === "streaming" || status === "submitted";

  const openNote = useMemo(() => {
    if (!pathname.startsWith("/vault/") || pathname === "/vault/graph") return null;
    const path = decodeURIComponent(pathname.slice("/vault/".length));
    return { path, name: path.split("/").pop()?.replace(/\.md$/, "") || path };
  }, [pathname]);

  const chatPersistenceDeps = useCallback(
    () => ({
      vaultMode,
      userId: userId ?? "",
      vaultCacheKey,
    }),
    [vaultMode, userId, vaultCacheKey],
  );

  const loadThreads = useCallback(async () => {
    if (!userId) {
      return;
    }
    const deps = chatPersistenceDeps();
    const loaded = (await clientListChatThreads(deps)) as ThreadSummary[];

    if (loaded.length === 0) {
      const created = await clientCreateChatThread(deps, {
        threadId: DEFAULT_THREAD_ID,
        title: "New conversation",
      });
      setThreads([
        {
          id: created.id,
          title: created.title,
          preview: null,
        },
      ]);
      setActiveThreadId(created.id);
      return;
    }

    setThreads(loaded);
    if (!loaded.find((thread) => thread.id === activeThreadId)) {
      setActiveThreadId(loaded[0].id);
    }
  }, [activeThreadId, setActiveThreadId, chatPersistenceDeps, userId]);

  const loadHistory = useCallback(
    async (threadId: string) => {
      setIsLoadingHistory(true);
      try {
        if (!userId) {
          setMessages([]);
          persistedSnapshots.current = new Map();
          return;
        }
        const records = await clientLoadChatMessages(
          chatPersistenceDeps(),
          threadId,
        );
        const loadedMessages = mapPersistedRowsToUIMessages(
          chatRecordsToHistoryRows(records),
        );
        setMessages(loadedMessages);
        persistedSnapshots.current = new Map(
          loadedMessages.map((message) => [
            message.id,
            getHistoryMessageSignature(message),
          ]),
        );
        if (userId && vaultMode === "local") {
          const settings = resolveSettingsForAgentRequest(
            userId,
            vaultMode,
            agentSettingsRef.current,
          );
          const storage = getClientVaultStorage();
          const restoredWrites =
            await reconstructPendingWriteApprovalsFromMessages({
              messages: loadedMessages,
              threadId,
              userId,
              policy: settings.policy,
              storage,
            });
          const restoredTools =
            await reconstructPendingLocalToolApprovalsFromMessages({
              messages: loadedMessages,
              threadId,
              userId,
              policy: settings.policy,
              storage,
            });
          setPendingWriteApprovals((current) => ({
            ...omitThreadPendingEntries(current, threadId),
            ...Object.fromEntries(
              restoredWrites.map((pending) => [
                pendingWriteApprovalStorageKey(pending.threadId, pending.toolCallId),
                pending,
              ]),
            ),
          }));
          setPendingLocalToolApprovals((current) => ({
            ...omitThreadPendingEntries(current, threadId),
            ...Object.fromEntries(
              restoredTools.map((pending) => [
                pendingLocalToolApprovalStorageKey(
                  pending.threadId,
                  pending.toolCallId,
                ),
                pending,
              ]),
            ),
          }));
          const derivedAfterRestore = deriveChatRequestVaultMode(loadedMessages, {
            uiVaultMode: vaultMode,
            pendingWriteApprovals: Object.fromEntries(
              restoredWrites.map((pending) => [
                pendingWriteApprovalStorageKey(pending.threadId, pending.toolCallId),
                pending,
              ]),
            ),
            pendingLocalToolApprovals: Object.fromEntries(
              restoredTools.map((pending) => [
                pendingLocalToolApprovalStorageKey(
                  pending.threadId,
                  pending.toolCallId,
                ),
                pending,
              ]),
            ),
          });
          activeChatVaultModeRef.current = derivedAfterRestore;
          activeChatSessionRef.current = makeToolCallOrigin(
            derivedAfterRestore,
            userId,
            vaultCacheKey,
          );
        } else {
          setPendingWriteApprovals({});
          setPendingLocalToolApprovals({});
        }
      } catch (e) {
        console.error("Failed to load chat history:", e);
        setMessages([]);
        persistedSnapshots.current = new Map();
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [setMessages, userId, vaultMode, vaultCacheKey, chatPersistenceDeps],
  );

  const notesUsedPaths = useMemo(
    () => collectNotePathsUsedSinceLastUserMessage(messages),
    [messages],
  );

  const refreshInferenceConsent = useCallback(async () => {
    const {
      getClientInferenceMode,
      clientHasByokConfigured,
      getClientByokStatus,
      buildClientByokChatHeaders,
    } = await import("@/lib/inference/credentials/client");
    const { readClientInferencePreferences } = await import(
      "@/lib/inference/preferences/client-storage"
    );
    const inferenceMode = getClientInferenceMode(userId);
    const byokStatus = getClientByokStatus(userId);
    const hostedPrefs = readClientInferencePreferences(userId);
    const inferenceHeaders = await buildClientByokChatHeaders(userId);
    const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
    const { isAccountlessLocalGuestUserId } = await import(
      "@/lib/account/local-guest-identity"
    );
    const state = await fetchInferenceConsentState(
      vaultMode,
      async (input, init) => {
        const headers = new Headers(init?.headers);
        for (const [key, value] of Object.entries(inferenceHeaders)) {
          headers.set(key, value);
        }
        const res = await acceptanceFetch(input, { ...init, headers }, userId);
        applyMaxAgentStepsFromResponse(res);
        try {
          const data = (await res.clone().json()) as {
            maxAgentStepsPerTurn?: number;
          };
          applyMaxAgentStepsFromPayload(data);
        } catch {
          // ignore malformed step payload
        }
        return res;
      },
      {
        inferenceMode,
        byokConfigured: clientHasByokConfigured(userId),
        providerId:
          inferenceMode === "byok"
            ? byokStatus?.providerId
            : hostedPrefs?.providerId,
        modelId:
          inferenceMode === "hosted" ? hostedPrefs?.modelId : undefined,
        userId,
        // Guests are never Clerk-signed-in; signed-in Clerk users have non-guest ids.
        isSignedIn: Boolean(userId) && !isAccountlessLocalGuestUserId(userId),
      },
    );
    setInferenceConsent(state);
    inferenceGateRef.current = outboundGateFromConsentState(state);
  }, [vaultMode, userId]);

  useEffect(() => {
    void refreshInferenceConsent();
  }, [refreshInferenceConsent]);

  useEffect(() => {
    if (!error) {
      return;
    }
    void refreshInferenceConsent();
  }, [error, refreshInferenceConsent]);

  useEffect(() => {
    const onFocus = () => {
      void refreshInferenceConsent();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshInferenceConsent();
      }
    };
    const onConsentChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string | null }>).detail;
      if (detail?.userId && userId && detail.userId !== userId) {
        return;
      }
      void refreshInferenceConsent();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(INFERENCE_CONSENT_CHANGED_EVENT, onConsentChanged);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(
        INFERENCE_CONSENT_CHANGED_EVENT,
        onConsentChanged,
      );
    };
  }, [refreshInferenceConsent, userId]);

  useEffect(() => {
    if (!userId) {
      return;
    }
    void Promise.resolve().then(() => {
      loadThreads().catch((e) => console.error("Failed to load threads", e));
    });
  }, [loadThreads, userId]);

  useEffect(() => {
    if (!userId) {
      return;
    }
    void Promise.resolve().then(() => {
      loadHistory(activeThreadId).catch((e) => console.error("Failed to load history", e));
    });
  }, [activeThreadId, loadHistory, userId]);

  useEffect(() => {
    if (isLoadingHistory || !userId) return;

    const enrichedForPersistence = messages.map((message) =>
      enrichMessagePartsWithToolOrigins(message, toolCallOriginsRef.current),
    );
    const unsaved = collectUnsavedHistoryMessages(
      enrichedForPersistence,
      persistedSnapshots.current,
    );
    if (unsaved.length === 0) return;

    clientSaveChatMessages(chatPersistenceDeps(), activeThreadId, unsaved)
      .then(() => {
        const messagesById = new Map(messages.map((message) => [message.id, message]));
        for (const persistedMessage of unsaved) {
          const liveMessage = messagesById.get(persistedMessage.messageUuid);
          if (!liveMessage) continue;

          persistedSnapshots.current.set(
            persistedMessage.messageUuid,
            getHistoryMessageSignature(liveMessage),
          );
        }
        loadThreads().catch(() => {});
      })
      .catch(console.error);
  }, [
    messages,
    isLoadingHistory,
    activeThreadId,
    loadThreads,
    userId,
    chatPersistenceDeps,
  ]);

  useEffect(() => {
    const container = streamRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (isLoadingHistory) {
      return;
    }
    syncActiveChatRequestVaultMode();
  }, [isLoadingHistory, messages, syncActiveChatRequestVaultMode]);

  async function clearThread() {
    if (!userId) {
      return;
    }
    const threadId = activeThreadId;
    await clientClearChatMessages(chatPersistenceDeps(), threadId);
    setMessages([]);
    persistedSnapshots.current = new Map();
    setPendingWriteApprovals((current) =>
      omitThreadPendingEntries(current, threadId),
    );
    setPendingLocalToolApprovals((current) =>
      omitThreadPendingEntries(current, threadId),
    );
    resetToolCallExecutionClaims();
    executedApprovalToolCalls.current.clear();
    await loadThreads();
  }

  async function startThread() {
    if (!userId) {
      return;
    }
    const created = await clientCreateChatThread(chatPersistenceDeps(), {
      threadId: crypto.randomUUID(),
      title: "New conversation",
    });
    setActiveThreadId(created.id);
    setIsHistoryOpen(false);
    await loadThreads();
    inputRef.current?.focus();
  }

  function submit() {
    if (!input.trim() || isLoading || !userId) return;
    if (!isInferenceConsentAllowed(inferenceConsent)) {
      return;
    }
    const text = input.trim();
    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    syncActiveChatRequestVaultMode();
    sendMessage({ text });
  }

  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  const canSend =
    input.trim().length > 0 &&
    !isLoading &&
    isInferenceConsentAllowed(inferenceConsent);

  const handleToolApprove = useCallback(
    (approvalId: string) => {
      syncActiveChatRequestVaultMode(approvalId);
      void addToolApprovalResponse({ id: approvalId, approved: true });
    },
    [addToolApprovalResponse, syncActiveChatRequestVaultMode],
  );

  const handleToolDeny = useCallback(
    (approvalId: string) => {
      syncActiveChatRequestVaultMode(approvalId);
      void addToolApprovalResponse({
        id: approvalId,
        approved: false,
        reason: "Denied by user",
      });
    },
    [addToolApprovalResponse, syncActiveChatRequestVaultMode],
  );

  const showNotesUsed =
    agentSettings.contextDisclosure.showNotesUsedInTurn && notesUsedPaths.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <header className="flex h-[var(--topbar-height)] shrink-0 items-center gap-2 border-b border-border px-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold leading-none text-[var(--text-strong)]">
            Agent
          </div>
          <div className="mt-1 truncate text-[11px] leading-none text-[var(--text-faint)]">
            {activeThread?.title || "New conversation"}
          </div>
        </div>

        <Link
          href="/settings/agent"
          className="sq-control focus-ring inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-strong)]"
          aria-label="Agent permissions"
          title="Agent permissions"
        >
          <ShieldAlert className="h-4 w-4" strokeWidth={1.5} />
        </Link>

        <Link
          href="/settings/inference"
          className="sq-control focus-ring inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-strong)]"
          aria-label="Inference settings"
          title="Inference settings"
        >
          <Settings className="h-4 w-4" strokeWidth={1.5} />
        </Link>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => setIsHistoryOpen(!isHistoryOpen)}
          data-active={isHistoryOpen}
          aria-label="Conversation history"
          title="Conversation history"
          className={cn(isHistoryOpen && "bg-[var(--surface-active)] text-[var(--text-strong)]")}
        >
          <History className="h-4 w-4" strokeWidth={1.5} />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={startThread}
          aria-label="New conversation"
          title="New conversation"
        >
          <SquarePen className="h-4 w-4" strokeWidth={1.5} />
        </Button>

        {onClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Close agent"
            className="xl:hidden"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </Button>
        ) : null}
      </header>

      {vaultMode === "local" ? (
        <p className="shrink-0 border-b border-border bg-[var(--paper)]/60 px-3 py-2 text-[11px] leading-snug text-[var(--text-faint)]">
          {LOCAL_VAULT_AGENT_NOTICE}
        </p>
      ) : null}

      {showNotesUsed ? <AgentNotesUsedStrip paths={notesUsedPaths} /> : null}

      {isHistoryOpen ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <div className="eyebrow px-1 pb-2 pt-1">Conversations</div>
          <div className="space-y-px">
            {threads.map((thread) => {
              const isActive = thread.id === activeThreadId;
              return (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => {
                    setActiveThreadId(thread.id);
                    setIsHistoryOpen(false);
                  }}
                  className={cn(
                    "sq-control flex w-full items-start gap-2 px-2 py-1.5 text-left outline-none",
                    isActive
                      ? "bg-[var(--brand-tint)]"
                      : "hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate text-[13px]",
                        isActive
                          ? "font-medium text-[var(--brand-deep)]"
                          : "text-[var(--text-strong)]",
                      )}
                    >
                      {thread.title || "New conversation"}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-[var(--text-faint)]">
                      {thread.preview || "Nothing said yet"}
                    </span>
                  </span>
                  {isActive ? (
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand-deep)]"
                      strokeWidth={2}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div ref={streamRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {inferenceConsent.status === "checking" ? (
            <div className="pb-2 text-[12.5px] text-[var(--text-muted)]">
              Checking inference consent…
            </div>
          ) : null}
          {inferenceConsentPrompt ? (
            <div className="pb-2">
              <InferenceConsentPrompt gate={inferenceConsentPrompt} />
            </div>
          ) : null}
          {isLoadingHistory ? (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--text-faint)]" />
            </div>
          ) : messages.length === 0 ? (
            <div className="pt-1">
              <p className="text-[13px] leading-relaxed text-[var(--text-muted)]">
                The agent reads and writes the same markdown files you do. Ask it something,
                or start here.
              </p>
              <div className="mt-3 space-y-1.5">
                {OPENERS.map((opener) => (
                  <button
                    key={opener}
                    type="button"
                    onClick={() => {
                      setInput(opener);
                      inputRef.current?.focus();
                    }}
                    className="sq-control block w-full border border-border bg-[var(--surface-sunken)] px-2.5 py-2 text-left text-[12.5px] leading-snug text-[var(--text-muted)] outline-none transition-colors hover:border-[color-mix(in_oklab,var(--brand),transparent_60%)] hover:text-[var(--text-strong)]"
                  >
                    {opener}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col pb-2">
              {Object.values(pendingWriteApprovals)
                .filter(
                  (pending) =>
                    pending.threadId === activeThreadId &&
                    customLocalApprovalApplies(messages, pending.toolCallId),
                )
                .map((pending) => (
                <AgentLocalWriteApproval
                  key={pendingWriteApprovalStorageKey(
                    pending.threadId,
                    pending.toolCallId,
                  )}
                  pending={pending}
                  vaultSession={{
                    vaultMode,
                    userId: userId ?? "",
                    vaultCacheKey,
                  }}
                  onDeny={() => {
                    void addToolOutput({
                      state: "output-error",
                      tool: "vault_write",
                      toolCallId: pending.toolCallId,
                      errorText: "Overwrite denied by user",
                    });
                    setPendingWriteApprovals((current) => {
                      const key = pendingWriteApprovalStorageKey(
                        pending.threadId,
                        pending.toolCallId,
                      );
                      const { [key]: _removed, ...rest } = current;
                      return rest;
                    });
                  }}
                  onApprove={() => {
                    if (!userId) {
                      return;
                    }
                    if (
                      !customLocalApprovalApplies(messages, pending.toolCallId)
                    ) {
                      return;
                    }
                    const vaultSession = {
                      vaultMode,
                      userId,
                      vaultCacheKey,
                    };
                    const execCheck = canExecutePendingWriteApproval(
                      pending,
                      vaultSession,
                    );
                    if (!execCheck.ok) {
                      void addToolOutput({
                        state: "output-error",
                        tool: "vault_write",
                        toolCallId: pending.toolCallId,
                        errorText: execCheck.reason,
                      });
                      setPendingWriteApprovals((current) => {
                        const key = pendingWriteApprovalStorageKey(
                          pending.threadId,
                          pending.toolCallId,
                        );
                        const { [key]: _removed, ...rest } = current;
                        return rest;
                      });
                      return;
                    }
                    setPendingWriteApprovals((current) => {
                      const key = pendingWriteApprovalStorageKey(
                        pending.threadId,
                        pending.toolCallId,
                      );
                      const { [key]: _removed, ...rest } = current;
                      return rest;
                    });
                    const liveSettings = resolveLiveAgentSettings(
                      userId,
                      vaultMode,
                      agentSettingsRef.current,
                    );
                    void executeApprovedLocalVaultTool({
                      userId,
                      vaultCacheKey,
                      threadId: pending.threadId,
                      toolCallId: pending.toolCallId,
                      toolName: "vault_write",
                      input: withToolCallOrigin(
                        {
                          path: pending.path,
                          content: pending.nextContent,
                          reason: pending.reason,
                          expectedRevisionId: pending.expectedRevisionId,
                        },
                        {
                          vaultMode: pending.originVaultMode!,
                          userId: pending.originUserId,
                          vaultCacheKey: pending.originVaultCacheKey,
                        },
                      ),
                      permissionPolicy: liveSettings.policy,
                      contextDisclosure: liveSettings.contextDisclosure,
                      addToolOutput: (opts) => {
                        void addToolOutput(opts);
                      },
                    });
                  }}
                />
              ))}
              {Object.values(pendingLocalToolApprovals)
                .filter(
                  (pending) =>
                    pending.threadId === activeThreadId &&
                    customLocalApprovalApplies(messages, pending.toolCallId),
                )
                .map((pending) => (
                  <AgentLocalToolApproval
                    key={pendingLocalToolApprovalStorageKey(
                      pending.threadId,
                      pending.toolCallId,
                    )}
                    pending={pending}
                    vaultSession={{
                      vaultMode,
                      userId: userId ?? "",
                      vaultCacheKey,
                    }}
                    onDeny={() => {
                      void addToolOutput({
                        state: "output-error",
                        tool: pending.toolName,
                        toolCallId: pending.toolCallId,
                        errorText: "Denied by user",
                      });
                      setPendingLocalToolApprovals((current) => {
                        const key = pendingLocalToolApprovalStorageKey(
                          pending.threadId,
                          pending.toolCallId,
                        );
                        const { [key]: _removed, ...rest } = current;
                        return rest;
                      });
                    }}
                    onApprove={() => {
                      if (!userId) {
                        return;
                      }
                      if (
                        !customLocalApprovalApplies(
                          messages,
                          pending.toolCallId,
                        )
                      ) {
                        return;
                      }
                      const vaultSession = {
                        vaultMode,
                        userId,
                        vaultCacheKey,
                      };
                      const execCheck = canExecutePendingLocalToolApproval(
                        pending,
                        vaultSession,
                      );
                      if (!execCheck.ok) {
                        void addToolOutput({
                          state: "output-error",
                          tool: pending.toolName,
                          toolCallId: pending.toolCallId,
                          errorText: execCheck.reason,
                        });
                        setPendingLocalToolApprovals((current) => {
                          const key = pendingLocalToolApprovalStorageKey(
                            pending.threadId,
                            pending.toolCallId,
                          );
                          const { [key]: _removed, ...rest } = current;
                          return rest;
                        });
                        return;
                      }
                      setPendingLocalToolApprovals((current) => {
                        const key = pendingLocalToolApprovalStorageKey(
                          pending.threadId,
                          pending.toolCallId,
                        );
                        const { [key]: _removed, ...rest } = current;
                        return rest;
                      });
                      const liveSettings = resolveLiveAgentSettings(
                        userId,
                        vaultMode,
                        agentSettingsRef.current,
                      );
                      void executeApprovedLocalVaultTool({
                        userId,
                        vaultCacheKey,
                        threadId: pending.threadId,
                        toolCallId: pending.toolCallId,
                        toolName: pending.toolName,
                        input: pending.input,
                        permissionPolicy: liveSettings.policy,
                        contextDisclosure: liveSettings.contextDisclosure,
                        addToolOutput: (opts) => {
                          void addToolOutput(opts);
                        },
                      });
                    }}
                  />
                ))}
              {messages.map((message) => (
                <Message
                  key={message.id}
                  message={message}
                  onToolApprove={handleToolApprove}
                  onToolDeny={handleToolDeny}
                />
              ))}
              {isLoading && messages[messages.length - 1]?.role === "user" ? (
                <div className="flex items-center gap-2 py-2 text-[12px] text-[var(--text-faint)]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Working…
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      <div className="shrink-0 px-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+0.625rem)] pt-1">
        {messages.length > 0 && !isHistoryOpen ? (
          <button
            type="button"
            onClick={clearThread}
            className="mb-1.5 inline-flex items-center gap-1 text-[11px] text-[var(--text-faint)] outline-none hover:text-[var(--text-strong)]"
          >
            <Trash2 className="h-3 w-3" strokeWidth={1.5} />
            Clear this conversation
          </button>
        ) : null}

        {inferenceConsent.status === "checking" ? (
          <div className="mb-2 text-[12.5px] text-[var(--text-muted)]">
            Checking inference consent…
          </div>
        ) : null}
        {inferenceConsentPrompt ? (
          <div className="mb-2">
            <InferenceConsentPrompt gate={inferenceConsentPrompt} />
          </div>
        ) : null}

        <div className="sq-card border border-border bg-card p-2 transition-[border-color] duration-500 hover:border-[color-mix(in_oklab,var(--brand),transparent_60%)] focus-within:border-[var(--brand)]">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            onInput={(event) => {
              const target = event.currentTarget;
              target.style.height = "auto";
              target.style.height = `${Math.min(target.scrollHeight, 160)}px`;
            }}
            rows={2}
            placeholder="Ask about your notes, or start a draft"
            className="block max-h-40 min-h-[44px] w-full resize-none bg-transparent px-1 text-[13.5px] leading-relaxed text-[var(--text-strong)] outline-none placeholder:text-[var(--text-faint)]"
          />

          <div className="mt-1.5 flex items-center gap-2">
            {openNote ? (
              <button
                type="button"
                onClick={() => {
                  setInput((current) =>
                    `${current}${current && !current.endsWith(" ") ? " " : ""}[[${openNote.path.replace(/\.md$/, "")}]] `,
                  );
                  inputRef.current?.focus();
                }}
                title={`Mention ${openNote.path}`}
                className="sq-control inline-flex min-w-0 max-w-[62%] items-center gap-1.5 border border-border bg-[var(--surface-sunken)] px-1.5 py-1 text-[11px] text-[var(--text-muted)] outline-none hover:border-[color-mix(in_oklab,var(--brand),transparent_60%)] hover:text-[var(--text-strong)]"
              >
                <FileText className="h-3 w-3 shrink-0" strokeWidth={1.5} />
                <span className="truncate font-mono">{openNote.name}</span>
              </button>
            ) : (
              <span className="text-[11px] text-[var(--text-faint)]">
                Enter to send · Shift + Enter for a line
              </span>
            )}

            <button
              type="button"
              onClick={submit}
              disabled={!canSend}
              aria-label="Send"
              className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-white outline-none transition-opacity disabled:opacity-45"
            >
              {isLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.25} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
