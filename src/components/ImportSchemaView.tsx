import React, { useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Filter,
  FolderArchive,
  GitCompare,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  ColumnFilterRule,
  DatasetMeta,
  FieldMapping,
  FieldRole,
  FilterOperator,
  InstitutionRecord,
  NeonQueueName,
  NeonStatusPayload,
  UnresolvedRuleConfig,
} from "../types";
import {
  buildDefaultColumnFilters,
  stringifyFieldValue,
} from "../utils/dataParser";

interface ImportSchemaViewProps {
  datasetMeta: DatasetMeta | null;
  firstRow: Record<string, unknown> | null;
  totalRows: number;
  mappings: FieldMapping[];
  unresolvedRules: UnresolvedRuleConfig;
  previewRecords: InstitutionRecord[];
  neonStatus: NeonStatusPayload | null;
  neonLoading: boolean;
  neonError: string | null;
  onRefreshNeonStatus: () => void;
  onNeonSignIn: (email: string, password: string) => Promise<void>;
  onNeonSignUp: (email: string, password: string, name?: string) => Promise<void>;
  onNeonSignOut: () => void;
  onLoadNeonQueue: (
    queue: NeonQueueName,
    limit: number,
    search: string
  ) => Promise<void>;
  onImportText: (rawText: string, fileName: string) => void;
  onUpdateMappings: (mappings: FieldMapping[]) => void;
  onUpdateRules: (rules: UnresolvedRuleConfig) => void;
  onProceedToTriage: () => void;
  onProceedToConflicts: () => void;
  onResetWorkspace: () => void;
}

const ROLE_OPTIONS: Array<{ value: FieldRole; label: string }> = [
  { value: "identifier", label: "Institution Name" },
  { value: "url", label: "Official Website URL" },
  { value: "location", label: "Location / Region" },
  { value: "accreditation", label: "Accreditation / Registry ID" },
  { value: "prior_status", label: "Workflow / Verification Status" },
  { value: "prior_note", label: "Prior Script Note" },
  { value: "flagged_fields", label: "Target / Flagged Fields" },
  { value: "attribute", label: "Verifiable Attribute" },
  { value: "ignore", label: "Ignore / Internal Metadata" },
];

const OPERATOR_OPTIONS: Array<{ value: FilterOperator; label: string }> = [
  { value: "equals", label: "Equals (exact, case-insensitive)" },
  { value: "contains", label: "Contains" },
  { value: "not_equals", label: "Not equals" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const NEON_QUEUES: Array<{
  id: NeonQueueName;
  stage: string;
  label: string;
  desc: string;
}> = [
  {
    id: "conflict",
    stage: "Stage 2 · Priority",
    label: "Open Conflicts",
    desc: "sync_status or origin = conflict",
  },
  {
    id: "research",
    stage: "Stage 1",
    label: "Research Queue",
    desc: "research_status = not_researched",
  },
  {
    id: "re_research",
    stage: "Stage 1b",
    label: "Re-Research Queue",
    desc: "research_origin = re_research",
  },
  {
    id: "sync",
    stage: "Stage 2",
    label: "Sync Queue",
    desc: "pending / held / conflict",
  },
  {
    id: "verification",
    stage: "Stage 3",
    label: "Deterministic Verify",
    desc: "applied & unverified",
  },
  {
    id: "flagged",
    stage: "Stage 4 · Gemini",
    label: "Flagged for Gemini",
    desc: "verification_status = flagged",
  },
  {
    id: "pending_review",
    stage: "Review",
    label: "Pending Review",
    desc: "research_status = pending_review",
  },
  {
    id: "verified",
    stage: "Done",
    label: "Verified",
    desc: "verification_status = verified",
  },
  {
    id: "all",
    stage: "All",
    label: "All Active",
    desc: "all non-duplicate rows",
  },
];

export const ImportSchemaView: React.FC<ImportSchemaViewProps> = ({
  datasetMeta,
  firstRow,
  totalRows,
  mappings,
  unresolvedRules,
  previewRecords,
  neonStatus,
  neonLoading,
  neonError,
  onRefreshNeonStatus,
  onNeonSignIn,
  onNeonSignUp,
  onNeonSignOut,
  onLoadNeonQueue,
  onImportText,
  onUpdateMappings,
  onUpdateRules,
  onProceedToTriage,
  onProceedToConflicts,
  onResetWorkspace,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedText, setPastedText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  // Collapsible secondary panels
  const [showSchemaTools, setShowSchemaTools] = useState(false);
  const [showOfflineFallback, setShowOfflineFallback] = useState(false);

  // Neon Auth & Queue state
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authLocalError, setAuthLocalError] = useState<string | null>(null);
  const [authProbeInfo, setAuthProbeInfo] = useState<{
    okStatus: number | null;
    jwksStatus: number | null;
    jwksKeyCount: number;
    dataApiRootStatus: number | null;
  } | null>(null);

  const [selectedQueue, setSelectedQueue] = useState<NeonQueueName>("conflict");
  const [queueLimit, setQueueLimit] = useState<number>(20);
  const [queueSearch, setQueueSearch] = useState("");
  const [isLoadingQueue, setIsLoadingQueue] = useState(false);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLocalError(null);
    setAuthSubmitting(true);
    try {
      if (authMode === "sign-in") {
        await onNeonSignIn(authEmail, authPassword);
      } else {
        await onNeonSignUp(authEmail, authPassword, authName);
      }
      setAuthPassword("");
    } catch (err) {
      setAuthLocalError(
        err instanceof Error ? err.message : "Authentication failed."
      );
      // Run lightweight read-only probe on error so user sees endpoint status
      fetch("/api/neon/auth/probe")
        .then((r) => (r.ok ? r.json() : null))
        .then((p) => {
          if (p) setAuthProbeInfo(p);
        })
        .catch(() => {});
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleFetchQueue = async () => {
    setImportError(null);
    setIsLoadingQueue(true);
    try {
      await onLoadNeonQueue(selectedQueue, queueLimit, queueSearch);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Failed to load queue from Neon."
      );
    } finally {
      setIsLoadingQueue(false);
    }
  };

  const handleFile = async (file: File) => {
    setImportError(null);
    try {
      const text = await file.text();
      onImportText(text, file.name);
      setPasteMode(false);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Failed to parse uploaded file."
      );
    }
  };

  const handlePasteSubmit = () => {
    setImportError(null);
    if (!pastedText.trim()) {
      setImportError("Paste JSON or CSV content before importing.");
      return;
    }
    try {
      const guessedExt =
        pastedText.trim().startsWith("{") || pastedText.trim().startsWith("[")
          ? "pasted_output.json"
          : "pasted_output.csv";
      onImportText(pastedText, guessedExt);
      setPasteMode(false);
      setPastedText("");
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Failed to parse pasted content."
      );
    }
  };

  const updateFieldMapping = (index: number, patch: Partial<FieldMapping>) => {
    const next = mappings.map((m, i) => (i === index ? { ...m, ...patch } : m));
    onUpdateMappings(next);
  };

  const updateFilterRule = (
    ruleId: string,
    patch: Partial<ColumnFilterRule>
  ) => {
    const next = unresolvedRules.columnFilters.map((r) =>
      r.id === ruleId ? { ...r, ...patch } : r
    );
    onUpdateRules({ ...unresolvedRules, columnFilters: next });
  };

  const addFilterRule = () => {
    const fallbackCol = datasetMeta?.columnOrder[0] ?? "";
    const newRule: ColumnFilterRule = {
      id: `rule-${Date.now()}`,
      column: fallbackCol,
      operator: "equals",
      value: "",
      enabled: true,
    };
    onUpdateRules({
      ...unresolvedRules,
      columnFilters: [...unresolvedRules.columnFilters, newRule],
    });
  };

  const removeFilterRule = (ruleId: string) => {
    onUpdateRules({
      ...unresolvedRules,
      columnFilters: unresolvedRules.columnFilters.filter(
        (r) => r.id !== ruleId
      ),
    });
  };

  const applyStandardPreset = () => {
    if (!datasetMeta) return;
    const preset = buildDefaultColumnFilters(datasetMeta.columnOrder);
    if (preset.filters.length > 0) {
      onUpdateRules({
        ...unresolvedRules,
        matchLogic: preset.matchLogic,
        columnFilters: preset.filters,
        treatEmptyAsUnresolved: preset.treatEmptyAsUnresolved,
      });
    }
  };

  const matchedQueueRecords = previewRecords.filter(
    (r) =>
      r.triageState === "unresolved" ||
      r.triageState === "needs_review" ||
      r.triageState === "api_error"
  );

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B0F17] p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Clear 4-Step Pipeline Orientation */}
        <div className="border-b border-slate-800 pb-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-100 tracking-tight">
                Neon Pipeline Console
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Connect to Neon PostgreSQL, load a test batch from any pipeline queue, and inspect research, conflicts, and verification step by step.
              </p>
            </div>
            {datasetMeta && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onResetWorkspace}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#111827] border border-slate-800 rounded-md hover:bg-slate-800 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear Batch ({totalRows})
                </button>
                <button
                  type="button"
                  onClick={onProceedToConflicts}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-amber-400 rounded-md hover:bg-amber-300 cursor-pointer"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  2. Research &amp; Conflicts
                </button>
                <button
                  type="button"
                  onClick={onProceedToTriage}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-sky-600 rounded-md hover:bg-sky-500 cursor-pointer"
                >
                  3. Gemini Verifier ({matchedQueueRecords.length})
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Workflow Map */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded border border-sky-800/60 bg-[#0F1521]">
              <div className="font-mono text-[11px] text-sky-400 font-semibold">
                Step 1 · Connect &amp; Load
              </div>
              <div className="mt-0.5 text-slate-300">
                Sign in to Neon Auth and load a queue batch (e.g. 20 rows).
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-[#0F1521]">
              <div className="font-mono text-[11px] text-amber-400 font-semibold">
                Step 2 · Research &amp; Sync
              </div>
              <div className="mt-0.5 text-slate-300">
                Preview Command Code output on dossiers/corpus, resolve conflicts, sync to Neon.
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-[#0F1521]">
              <div className="font-mono text-[11px] text-emerald-400 font-semibold">
                Step 3 · Det. Verify
              </div>
              <div className="mt-0.5 text-slate-300">
                Zero-token check against dossiers &amp; corpus before escalating gaps.
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-[#0F1521]">
              <div className="font-mono text-[11px] text-slate-300 font-semibold">
                Step 4 · Gemini Verifier
              </div>
              <div className="mt-0.5 text-slate-300">
                Escalate flagged fields to Gemini live web search and save back to Neon.
              </div>
            </div>
          </div>
        </div>

        {(importError || neonError || authLocalError) && (
          <div
            role="alert"
            className="p-4 bg-rose-950/40 border border-rose-900/70 rounded-md text-xs text-rose-200 space-y-1.5"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">
                {authLocalError || neonError || importError}
              </span>
            </div>
            {authProbeInfo && (
              <div className="pl-6 font-mono text-[11px] text-rose-300/90">
                Endpoint check — Auth /ok: HTTP {authProbeInfo.okStatus ?? "?"} · JWKS: HTTP{" "}
                {authProbeInfo.jwksStatus ?? "?"} ({authProbeInfo.jwksKeyCount} key) · Data API: HTTP{" "}
                {authProbeInfo.dataApiRootStatus ?? "?"}
              </div>
            )}
          </div>
        )}

        {/* Primary Neon Connection & Evidence Status */}
        <section className="p-5 rounded-md border border-slate-800 bg-[#111827] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <Database className="w-4 h-4 text-sky-400" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Neon Database &amp; Local Evidence
                </h2>
                <span
                  className={`font-mono text-xs font-semibold ${
                    neonStatus?.neon.connected
                      ? "text-emerald-400"
                      : "text-amber-400"
                  }`}
                >
                  {neonStatus?.neon.connected
                    ? `Connected (${neonStatus.neon.host})`
                    : neonStatus?.env.neonUrlVar
                    ? "Sign in required to query Neon"
                    : "NEON_DATA_API_URL missing"}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <FolderArchive className="w-3.5 h-3.5 text-emerald-400" />
                  Dossiers unpacked:{" "}
                  <strong className="text-slate-200">
                    {neonStatus?.evidence.dossiersCount ?? 0}
                  </strong>
                </span>
                <span>
                  Corpus .jsonl:{" "}
                  <strong
                    className={
                      neonStatus?.evidence.corpusReady
                        ? "text-emerald-400"
                        : "text-amber-300"
                    }
                  >
                    {neonStatus?.evidence.corpusReady
                      ? `${neonStatus.evidence.corpusFiles.length} file(s)`
                      : "Not uploaded yet"}
                  </strong>
                </span>
                {neonStatus?.env.detectedKeyNames && (
                  <span>
                    Secrets active:{" "}
                    <span className="text-slate-300">
                      {neonStatus.env.detectedKeyNames.join(", ")}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {neonStatus?.session?.authenticated && (
                <button
                  type="button"
                  onClick={onNeonSignOut}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 bg-[#0B0F17] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign out ({neonStatus.session.user?.email})
                </button>
              )}
              <button
                type="button"
                onClick={onRefreshNeonStatus}
                disabled={neonLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#161F30] border border-slate-700 rounded hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${neonLoading ? "animate-spin" : ""}`}
                />
                Refresh
              </button>
            </div>
          </div>

          {/* Sign In / Create Account Card */}
          {!neonStatus?.neon.connected && neonStatus?.env.neonAuthUrlVar && (
            <form
              onSubmit={handleAuthSubmit}
              className="p-4 rounded-md bg-[#0B0F17] border border-slate-800 space-y-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  <span>Authenticate via Neon Auth</span>
                </div>
                <div className="inline-flex p-0.5 bg-[#111827] border border-slate-800 rounded text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("sign-in");
                      setAuthLocalError(null);
                    }}
                    className={`px-3 py-1 rounded cursor-pointer ${
                      authMode === "sign-in"
                        ? "bg-[#1E293B] text-slate-100 font-medium"
                        : "text-slate-400"
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("sign-up");
                      setAuthLocalError(null);
                    }}
                    className={`px-3 py-1 rounded cursor-pointer ${
                      authMode === "sign-up"
                        ? "bg-[#1E293B] text-slate-100 font-medium"
                        : "text-slate-400"
                    }`}
                  >
                    Create Account
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-400 leading-relaxed">
                Neon Data API requires a JWT issued by your project&apos;s Neon Auth service (stored in your database&apos;s <span className="font-mono text-slate-300">neon_auth</span> schema, separate from your Neon Console login). If you haven&apos;t created a Neon Auth user for this database yet, switch to <strong className="text-slate-200">Create Account</strong> first.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                {authMode === "sign-up" && (
                  <input
                    type="text"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="Display name"
                    className="px-3 py-2 text-xs bg-[#111827] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  />
                )}
                <input
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="Email address..."
                  className="px-3 py-2 text-xs bg-[#111827] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  required
                  minLength={authMode === "sign-up" ? 8 : 1}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={
                    authMode === "sign-up"
                      ? "Password (min 8 chars)..."
                      : "Password..."
                  }
                  className="px-3 py-2 text-xs bg-[#111827] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  {authSubmitting && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  {authMode === "sign-in"
                    ? "Sign In & Connect"
                    : "Create Account & Connect"}
                </button>
              </div>
            </form>
          )}

          {/* Queue Selector & Counts when Connected */}
          {neonStatus?.neon.connected && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                {NEON_QUEUES.map((q) => {
                  const cnt = neonStatus.neon.counts?.[q.id];
                  const isSel = selectedQueue === q.id;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setSelectedQueue(q.id)}
                      className={`p-3 rounded border text-left transition-colors cursor-pointer ${
                        isSel
                          ? "bg-[#161F30] border-sky-500"
                          : "bg-[#0B0F17] border-slate-800 hover:border-slate-700"
                      }`}
                    >
                      <div className="text-[10px] font-mono text-slate-500 uppercase">
                        {q.stage}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-200">
                          {q.label}
                        </span>
                        <span
                          className={`font-mono tabular-nums text-xs font-bold ${
                            q.id === "conflict" && (cnt ?? 0) > 0
                              ? "text-amber-400"
                              : q.id === "verified"
                              ? "text-emerald-400"
                              : "text-sky-400"
                          }`}
                        >
                          {cnt ?? "—"}
                        </span>
                      </div>
                      <div className="mt-1 text-[10px] font-mono text-slate-500 truncate">
                        {q.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-3 p-3 rounded bg-[#0B0F17] border border-slate-800">
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Queue:</span>
                  <select
                    value={selectedQueue}
                    onChange={(e) =>
                      setSelectedQueue(e.target.value as NeonQueueName)
                    }
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-sky-500"
                  >
                    {NEON_QUEUES.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.label} ({neonStatus.neon.counts?.[q.id] ?? "?"})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Test Limit:</span>
                  <select
                    value={queueLimit}
                    onChange={(e) => setQueueLimit(Number(e.target.value))}
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-sky-500"
                  >
                    {[10, 20, 50, 100, 200].map((n) => (
                      <option key={n} value={n}>
                        {n} rows
                      </option>
                    ))}
                  </select>
                </div>

                <input
                  type="text"
                  value={queueSearch}
                  onChange={(e) => setQueueSearch(e.target.value)}
                  placeholder="Optional institution name filter..."
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />

                <button
                  type="button"
                  onClick={handleFetchQueue}
                  disabled={isLoadingQueue}
                  className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isLoadingQueue ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Database className="w-3.5 h-3.5" />
                  )}
                  Load Queue into Workspace
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Secondary Collapsible: Field Mapping & Filter Rules (when batch loaded) */}
        {datasetMeta && mappings.length > 0 && (
          <section className="rounded-md border border-slate-800 bg-[#111827] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowSchemaTools((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-[#161F30] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 text-xs">
                <Filter className="w-4 h-4 text-slate-400" />
                <span className="font-display text-sm font-semibold text-slate-200">
                  Loaded Batch Schema &amp; Gemini Verifier Rules
                </span>
                <span className="font-mono text-slate-400">
                  ({datasetMeta.fileName} · {totalRows} rows ·{" "}
                  {mappings.filter((m) => m.verifyEnabled).length} verifiable fields)
                </span>
              </div>
              {showSchemaTools ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showSchemaTools && (
              <div className="p-5 border-t border-slate-800 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <div className="inline-flex items-center p-0.5 bg-[#0B0F17] border border-slate-800 rounded">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateRules({ ...unresolvedRules, matchLogic: "AND" })
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                          unresolvedRules.matchLogic === "AND"
                            ? "bg-[#1E293B] text-slate-100"
                            : "text-slate-400"
                        }`}
                      >
                        Match ALL (AND)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateRules({ ...unresolvedRules, matchLogic: "OR" })
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                          unresolvedRules.matchLogic === "OR"
                            ? "bg-[#1E293B] text-slate-100"
                            : "text-slate-400"
                        }`}
                      >
                        Match ANY (OR)
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={applyStandardPreset}
                      className="px-3 py-1.5 text-xs font-medium text-sky-300 bg-[#161F30] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
                    >
                      Auto-Detect Status Columns
                    </button>
                    <button
                      type="button"
                      onClick={addFilterRule}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#161F30] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Filter
                    </button>
                  </div>
                  <span className="text-xs text-slate-400">
                    Matched for Gemini Verifier:{" "}
                    <strong className="font-mono text-amber-400">
                      {matchedQueueRecords.length}
                    </strong>{" "}
                    / {previewRecords.length}
                  </span>
                </div>

                {unresolvedRules.columnFilters.length > 0 && (
                  <div className="space-y-2">
                    {unresolvedRules.columnFilters.map((rule) => {
                      const needsValue =
                        rule.operator !== "is_empty" &&
                        rule.operator !== "is_not_empty";
                      return (
                        <div
                          key={rule.id}
                          className="flex flex-wrap items-center gap-2 p-2 bg-[#0B0F17] border border-slate-800 rounded"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              updateFilterRule(rule.id, { enabled: !rule.enabled })
                            }
                            className={`w-5 h-5 rounded border flex items-center justify-center cursor-pointer ${
                              rule.enabled
                                ? "bg-sky-600 border-sky-500 text-white"
                                : "bg-[#111827] border-slate-700 text-transparent"
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <select
                            value={rule.column}
                            onChange={(e) =>
                              updateFilterRule(rule.id, { column: e.target.value })
                            }
                            className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-200"
                          >
                            {datasetMeta.columnOrder.map((col) => (
                              <option key={col} value={col}>
                                {col}
                              </option>
                            ))}
                          </select>
                          <select
                            value={rule.operator}
                            onChange={(e) =>
                              updateFilterRule(rule.id, {
                                operator: e.target.value as FilterOperator,
                              })
                            }
                            className="px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-slate-200"
                          >
                            {OPERATOR_OPTIONS.map((op) => (
                              <option key={op.value} value={op.value}>
                                {op.label}
                              </option>
                            ))}
                          </select>
                          {needsValue && (
                            <input
                              type="text"
                              value={rule.value}
                              onChange={(e) =>
                                updateFilterRule(rule.id, { value: e.target.value })
                              }
                              placeholder="Value..."
                              className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-200"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => removeFilterRule(rule.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="overflow-x-auto max-h-80 border border-slate-800 rounded">
                  <table className="w-full text-left border-collapse">
                    <thead className="sticky top-0 bg-[#0F1521] z-10">
                      <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                        <th className="py-2 px-3">Verify</th>
                        <th className="py-2 px-3">Column</th>
                        <th className="py-2 px-3">Sample</th>
                        <th className="py-2 px-3">Role</th>
                        <th className="py-2 px-3">Prompt Hint</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-xs">
                      {mappings.map((mapping, idx) => {
                        const sampleVal = stringifyFieldValue(
                          firstRow?.[mapping.key]
                        );
                        return (
                          <tr key={mapping.key} className="hover:bg-[#161F30]">
                            <td className="py-2 px-3">
                              <button
                                type="button"
                                onClick={() =>
                                  updateFieldMapping(idx, {
                                    verifyEnabled: !mapping.verifyEnabled,
                                  })
                                }
                                className={`w-5 h-5 rounded border flex items-center justify-center cursor-pointer ${
                                  mapping.verifyEnabled
                                    ? "bg-sky-600 border-sky-500 text-white"
                                    : "bg-[#0B0F17] border-slate-700 text-transparent"
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-200 whitespace-nowrap">
                              {mapping.key}
                            </td>
                            <td
                              className="py-2 px-3 text-slate-400 max-w-[200px] truncate"
                              title={sampleVal}
                            >
                              {sampleVal || "(empty)"}
                            </td>
                            <td className="py-2 px-3">
                              <select
                                value={mapping.role}
                                onChange={(e) => {
                                  const newRole = e.target.value as FieldRole;
                                  const autoVerify =
                                    newRole !== "ignore" &&
                                    newRole !== "prior_status" &&
                                    newRole !== "prior_note" &&
                                    newRole !== "flagged_fields";
                                  updateFieldMapping(idx, {
                                    role: newRole,
                                    verifyEnabled: autoVerify,
                                  });
                                }}
                                className="px-2 py-1 text-xs bg-[#0B0F17] border border-slate-700 rounded text-slate-200"
                              >
                                {ROLE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-3 min-w-[220px]">
                              <input
                                type="text"
                                value={mapping.promptHint}
                                disabled={!mapping.verifyEnabled}
                                onChange={(e) =>
                                  updateFieldMapping(idx, {
                                    promptHint: e.target.value,
                                  })
                                }
                                className="w-full px-2 py-1 text-xs bg-[#0B0F17] border border-slate-700 rounded text-slate-200 disabled:opacity-40"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Secondary Collapsible: Offline CSV/JSON Import Fallback */}
        <section className="rounded-md border border-slate-800/80 bg-[#111827]/70 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowOfflineFallback((v) => !v)}
            className="w-full px-5 py-3 flex items-center justify-between text-left hover:bg-[#161F30] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Upload className="w-3.5 h-3.5" />
              <span>Offline Fallback: Import local .csv / .json file</span>
            </div>
            {showOfflineFallback ? (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500" />
            )}
          </button>

          {showOfflineFallback && (
            <div className="p-5 border-t border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.csv,.tsv,application/json,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFile(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 cursor-pointer"
                >
                  Choose .csv / .json File
                </button>
                <button
                  type="button"
                  onClick={() => setPasteMode((prev) => !prev)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#161F30] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
                >
                  {pasteMode ? "Hide Paste" : "Paste Raw JSON/CSV"}
                </button>
              </div>
              {pasteMode && (
                <div className="space-y-2">
                  <textarea
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    rows={5}
                    placeholder="Paste JSON array/object or CSV rows..."
                    className="w-full p-2.5 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={handlePasteSubmit}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 cursor-pointer"
                  >
                    Parse Pasted Data
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
