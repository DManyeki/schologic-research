import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  FileJson,
  FolderSearch,
  GitCompare,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type {
  DeterministicVerifyPayload,
  InstitutionRecord,
  ResearchPreviewPayload,
  SyncDiffField,
} from "../types";
import { stringifyFieldValue } from "../utils/dataParser";

interface ConflictsSyncViewProps {
  records: InstitutionRecord[];
  selectedRecordId: string | null;
  neonConnected: boolean;
  neonAuthHeader: Record<string, string>;
  onSelectRecord: (id: string) => void;
  onUpdateHint: (recordId: string, hint: string) => void;
  onNeonRowUpdated: (
    institutionRow: Record<string, unknown>,
    stagingRow?: Record<string, unknown> | null
  ) => void;
  onEscalateToGemini: (recordId: string, fieldKey?: string) => void;
  onGoToNeonImport: () => void;
}

const STAGE1_MODELS = [
  {
    id: "stealth/glyph-cluster:free",
    label: "Command Code · stealth/glyph-cluster:free",
  },
  {
    id: "deepseek/deepseek-v4.1-flash",
    label: "Command Code · deepseek/deepseek-v4.1-flash",
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
  },
  {
    id: "gemini-3.5-flash",
    label: "Gemini 3.5 Flash",
  },
];

type DiffFilterMode = "changes_and_conflicts" | "conflicts_only" | "all";

type FieldResolutionChoice =
  | "use_staged"
  | "keep_canonical"
  | "edited"
  | "route_re_research";

interface FieldResolutionState {
  choice: FieldResolutionChoice;
  editedRaw?: string;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function formatDiffVal(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

function parseEditedValue(rawText: string, templateVal: unknown): unknown {
  const trimmed = rawText.trim();
  if (trimmed === "" || /^null$/i.test(trimmed)) return null;
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return rawText;
    }
  }
  if (typeof templateVal === "number" && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return rawText;
}

function hasRecordConflict(record: InstitutionRecord): boolean {
  const syncSt = String(record.raw.sync_status ?? "").toLowerCase();
  const origin = String(record.raw.research_origin ?? "").toLowerCase();
  const rawConflict = record.raw.conflict;
  const hasConflictArr = Array.isArray(rawConflict)
    ? rawConflict.length > 0
    : typeof rawConflict === "string" &&
      rawConflict.trim() !== "" &&
      rawConflict.trim() !== "[]";
  return (
    syncSt === "conflict" ||
    origin === "conflict" ||
    hasConflictArr ||
    Boolean(record.stagingRaw)
  );
}

export const ConflictsSyncView: React.FC<ConflictsSyncViewProps> = ({
  records,
  selectedRecordId,
  neonConnected,
  neonAuthHeader,
  onSelectRecord,
  onUpdateHint,
  onNeonRowUpdated,
  onEscalateToGemini,
  onGoToNeonImport,
}) => {
  const [listFilter, setListFilter] = useState<"conflicts" | "all">("conflicts");
  const [listSearch, setListSearch] = useState("");
  const [diffFilter, setDiffFilter] = useState<DiffFilterMode>(
    "changes_and_conflicts"
  );

  const [stage1Model, setStage1Model] = useState<string>(
    "stealth/glyph-cluster:free"
  );
  const [useExternalSearch, setUseExternalSearch] = useState(false);

  const [isResearching, setIsResearching] = useState(false);
  const [isSavingStaging, setIsSavingStaging] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isVerifyingDet, setIsVerifyingDet] = useState(false);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);

  const [researchPreviewById, setResearchPreviewById] = useState<
    Record<string, ResearchPreviewPayload>
  >({});
  const [syncPreviewById, setSyncPreviewById] = useState<
    Record<string, { fields: SyncDiffField[]; conflictCount: number; autoApplyCount: number; unchangedCount: number }>
  >({});
  const [detVerifyById, setDetVerifyById] = useState<
    Record<string, DeterministicVerifyPayload>
  >({});

  const [resolutionsByRecord, setResolutionsByRecord] = useState<
    Record<string, Record<string, FieldResolutionState>>
  >({});
  const [editingColumn, setEditingColumn] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");

  const [showRaw4Root, setShowRaw4Root] = useState(false);
  const [showDossierDrawer, setShowDossierDrawer] = useState(false);
  const [dossierData, setDossierData] = useState<Record<string, unknown> | null>(
    null
  );
  const [dossierLoading, setDossierLoading] = useState(false);
  const [cachedSnippet, setCachedSnippet] = useState<{
    filename: string;
    content: string;
  } | null>(null);

  const [actionBanner, setActionBanner] = useState<{
    kind: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const filteredRecords = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return records.filter((r) => {
      if (listFilter === "conflicts" && !hasRecordConflict(r)) {
        return false;
      }
      if (q) {
        const hay = `${r.displayName} ${r.id} ${r.locationLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, listFilter, listSearch]);

  const activeRecord = useMemo(() => {
    const pool = filteredRecords.length > 0 ? filteredRecords : records;
    return (
      pool.find((r) => r.id === selectedRecordId) ?? pool[0] ?? null
    );
  }, [filteredRecords, records, selectedRecordId]);

  const activeInstId = activeRecord
    ? String(activeRecord.neonId || activeRecord.raw.id || activeRecord.id)
    : "";

  const activeResearch = activeRecord
    ? researchPreviewById[activeRecord.id] ?? null
    : null;
  const activeDet = activeRecord ? detVerifyById[activeRecord.id] ?? null : null;

  const activeDiff = useMemo(() => {
    if (!activeRecord) return null;
    if (activeResearch) return activeResearch.diffPreview;
    return syncPreviewById[activeRecord.id] ?? null;
  }, [activeRecord, activeResearch, syncPreviewById]);

  // Compute default resolution decisions whenever activeDiff updates
  useEffect(() => {
    if (!activeRecord || !activeDiff) return;
    setResolutionsByRecord((prev) => {
      if (prev[activeRecord.id]) return prev;
      const initial: Record<string, FieldResolutionState> = {};
      for (const f of activeDiff.fields) {
        if (f.classification === "auto_fill" || f.classification === "auto_upgrade") {
          initial[f.column] = { choice: "use_staged" };
        } else if (f.classification === "conflict") {
          initial[f.column] = { choice: "keep_canonical" };
        }
      }
      return { ...prev, [activeRecord.id]: initial };
    });
  }, [activeRecord, activeDiff]);

  // Fetch server-computed sync-preview when selecting a record without cached diff
  useEffect(() => {
    if (!activeRecord || activeResearch || syncPreviewById[activeRecord.id]) {
      return;
    }
    let cancelled = false;
    setIsLoadingDiff(true);
    fetch("/api/pipeline/sync-preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...neonAuthHeader,
      },
      body: JSON.stringify({
        institutionId: activeInstId,
        institution: activeRecord.raw,
        staging: activeRecord.stagingRaw ?? null,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !data?.diff) return;
        setSyncPreviewById((prev) => ({
          ...prev,
          [activeRecord.id]: data.diff,
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoadingDiff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRecord, activeInstId, activeResearch, syncPreviewById, neonAuthHeader]);

  // Reset dossier drawer data when changing record
  useEffect(() => {
    setDossierData(null);
    setCachedSnippet(null);
    setEditingColumn(null);
    if (!showDossierDrawer || !activeInstId) return;
    let cancelled = false;
    setDossierLoading(true);
    fetch(`/api/evidence/dossier/${encodeURIComponent(activeInstId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) setDossierData(data?.dossier ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setDossierLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeInstId, showDossierDrawer]);

  const handleLoadSnippet = async (filename: string) => {
    if (!activeInstId || !filename) return;
    try {
      const res = await fetch(
        `/api/evidence/file/${encodeURIComponent(activeInstId)}?filename=${encodeURIComponent(filename)}`
      );
      if (!res.ok) return;
      const data = await res.json();
      setCachedSnippet({
        filename: String(data.filename ?? filename),
        content: String(data.content ?? ""),
      });
    } catch {
      // ignore snippet error
    }
  };

  const setFieldResolution = (
    column: string,
    state: FieldResolutionState
  ) => {
    if (!activeRecord) return;
    setResolutionsByRecord((prev) => ({
      ...prev,
      [activeRecord.id]: {
        ...(prev[activeRecord.id] ?? {}),
        [column]: state,
      },
    }));
  };

  const handleRunStage1Research = async () => {
    if (!activeRecord) return;
    setActionBanner(null);
    setIsResearching(true);
    try {
      const res = await fetch("/api/pipeline/research", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...neonAuthHeader,
        },
        body: JSON.stringify({
          institutionId: activeInstId,
          institution: activeRecord.raw,
          model: stage1Model,
          useExternalSearch,
          researcherHint: activeRecord.researcherHint,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Stage 1 research failed (${res.status})`);
      }
      const preview = data as ResearchPreviewPayload;
      setResearchPreviewById((prev) => ({
        ...prev,
        [activeRecord.id]: preview,
      }));
      // Initialize default resolution picks from fresh preview
      const freshRes: Record<string, FieldResolutionState> = {};
      for (const f of preview.diffPreview.fields) {
        if (
          f.classification === "auto_fill" ||
          f.classification === "auto_upgrade"
        ) {
          freshRes[f.column] = { choice: "use_staged" };
        } else if (f.classification === "conflict") {
          freshRes[f.column] = { choice: "keep_canonical" };
        }
      }
      setResolutionsByRecord((prev) => ({
        ...prev,
        [activeRecord.id]: freshRes,
      }));
      setActionBanner({
        kind: "info",
        text: `Stage 1 Preview ready (${preview.modelUsed}, ${preview.validation.operatorCount}/3 operators): ${preview.diffPreview.autoApplyCount} auto-updates, ${preview.diffPreview.conflictCount} conflicts. Inspect diffs before saving or syncing.`,
      });
    } catch (err) {
      setActionBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Stage 1 research failed.",
      });
    } finally {
      setIsResearching(false);
    }
  };

  const handleSaveToStaging = async () => {
    if (!activeRecord || !activeResearch) return;
    if (!neonConnected) {
      setActionBanner({
        kind: "error",
        text: "Connect to Neon in Neon & Schema before writing staging to DB.",
      });
      return;
    }
    setActionBanner(null);
    setIsSavingStaging(true);
    try {
      const res = await fetch("/api/pipeline/save-staging", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...neonAuthHeader,
        },
        body: JSON.stringify({
          institutionId: activeInstId,
          modelUsed: activeResearch.modelUsed,
          payload4Root: activeResearch.payload4Root,
          flattenedColumns: activeResearch.flattenedColumns,
          sourcesByColumn: activeResearch.sourcesByColumn,
          validation: activeResearch.validation,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to save staging to Neon.");
      }
      if (data.institution) {
        onNeonRowUpdated(data.institution, data.staging ?? null);
      }
      setActionBanner({
        kind: "success",
        text: `Saved Stage 1 output for "${activeRecord.displayName}" into Neon staging.`,
      });
    } catch (err) {
      setActionBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Save to staging failed.",
      });
    } finally {
      setIsSavingStaging(false);
    }
  };

  const handleRunDeterministicVerify = async (saveToNeon: boolean) => {
    if (!activeRecord) return;
    if (saveToNeon && !neonConnected) {
      setActionBanner({
        kind: "error",
        text: "Sign in to Neon before committing verification status.",
      });
      return;
    }
    setActionBanner(null);
    setIsVerifyingDet(true);
    try {
      const res = await fetch("/api/pipeline/verify-deterministic", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...neonAuthHeader,
        },
        body: JSON.stringify({
          institutionId: activeInstId,
          institution: activeRecord.raw,
          saveToNeon,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Deterministic verification failed.");
      }
      const verifyPayload = data.verification as DeterministicVerifyPayload;
      setDetVerifyById((prev) => ({
        ...prev,
        [activeRecord.id]: verifyPayload,
      }));
      if (saveToNeon && data.institution) {
        onNeonRowUpdated(data.institution, activeRecord.stagingRaw ?? null);
      }
      setActionBanner({
        kind: verifyPayload.recommendedVerificationStatus === "verified" ? "success" : "info",
        text: `Deterministic Verify (0 LLM tokens): ${verifyPayload.confirmedFields.length} confirmed, ${verifyPayload.unverifiedFields.length} unverified, ${verifyPayload.contradictedFields.length} contradicted · Quorum ${verifyPayload.operatorCount}/3 (${verifyPayload.recommendedVerificationStatus}).`,
      });
    } catch (err) {
      setActionBanner({
        kind: "error",
        text:
          err instanceof Error
            ? err.message
            : "Deterministic verification failed.",
      });
    } finally {
      setIsVerifyingDet(false);
    }
  };

  const handleApplySync = async () => {
    if (!activeRecord || !activeDiff) return;
    if (!neonConnected) {
      setActionBanner({
        kind: "error",
        text: "Connect to Neon in Neon & Schema before applying sync updates.",
      });
      return;
    }

    const resMap = resolutionsByRecord[activeRecord.id] ?? {};
    const updates: Record<string, unknown> = {};
    const routeToReResearchFields: string[] = [];

    for (const f of activeDiff.fields) {
      if (f.classification === "locked") continue;
      const sel = resMap[f.column];
      if (!sel) continue;
      if (sel.choice === "use_staged") {
        updates[f.column] =
          f.recommendedValue !== undefined ? f.recommendedValue : f.stagedValue;
      } else if (sel.choice === "edited" && sel.editedRaw !== undefined) {
        updates[f.column] = parseEditedValue(sel.editedRaw, f.canonicalValue);
      } else if (sel.choice === "route_re_research") {
        routeToReResearchFields.push(f.column);
      }
    }

    setActionBanner(null);
    setIsSyncing(true);
    try {
      const res = await fetch("/api/pipeline/sync-apply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...neonAuthHeader,
        },
        body: JSON.stringify({
          institutionId: activeInstId,
          updates,
          remainingConflicts: [],
          routeToReResearchFields,
          changelogEntry: {
            actor: "veritashe:conflicts_sync_ui",
            updated_fields: Object.keys(updates),
            routed_re_research: routeToReResearchFields,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to apply sync to Neon.");
      }

      if (data.institution) {
        onNeonRowUpdated(data.institution, activeRecord.stagingRaw ?? null);
      }
      // Refresh diff preview after sync
      setResearchPreviewById((prev) => {
        const next = { ...prev };
        delete next[activeRecord.id];
        return next;
      });
      setSyncPreviewById((prev) => {
        const next = { ...prev };
        delete next[activeRecord.id];
        return next;
      });
      setResolutionsByRecord((prev) => {
        const next = { ...prev };
        delete next[activeRecord.id];
        return next;
      });

      setActionBanner({
        kind: "success",
        text:
          routeToReResearchFields.length > 0
            ? `Committed ${Object.keys(updates).length} update(s) and routed ${routeToReResearchFields.join(", ")} back to re_research.`
            : `Synced ${Object.keys(updates).length} field(s) to Neon for "${activeRecord.displayName}" (verification_status: unverified).`,
      });
    } catch (err) {
      setActionBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Sync commit failed.",
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const visibleDiffFields = useMemo(() => {
    if (!activeDiff) return [];
    if (diffFilter === "conflicts_only") {
      return activeDiff.fields.filter((f) => f.classification === "conflict");
    }
    if (diffFilter === "changes_and_conflicts") {
      return activeDiff.fields.filter(
        (f) => f.classification !== "unchanged" && f.classification !== "locked"
      );
    }
    return activeDiff.fields;
  }, [activeDiff, diffFilter]);

  if (records.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-[#0B0F17]">
        <div className="max-w-md text-center space-y-4 p-8 rounded-md border border-slate-800 bg-[#111827]">
          <GitCompare className="w-8 h-8 text-amber-400 mx-auto" />
          <h2 className="font-display text-lg font-semibold text-slate-100">
            No Queue Loaded for Conflict &amp; Sync Review
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Connect to Neon under <span className="text-slate-200 font-medium">Neon &amp; Schema</span> and load a queue (e.g. <span className="font-mono text-amber-300">conflict</span>, <span className="font-mono text-sky-300">sync</span>, or <span className="font-mono text-emerald-300">research</span>) with a test limit first.
          </p>
          <button
            type="button"
            onClick={onGoToNeonImport}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-sky-600 rounded-md hover:bg-sky-500 transition-colors cursor-pointer"
          >
            <Database className="w-3.5 h-3.5" />
            Open Neon &amp; Schema
          </button>
        </div>
      </div>
    );
  }

  const currentResMap = activeRecord
    ? resolutionsByRecord[activeRecord.id] ?? {}
    : {};

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[#0B0F17]">
      {/* Left Queue List */}
      <aside className="w-80 shrink-0 border-r border-slate-800 bg-[#0F1521] flex flex-col min-h-0">
        <div className="p-3.5 border-b border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-xs font-semibold uppercase tracking-wider text-slate-300">
              Pipeline &amp; Conflicts
            </h2>
            <span className="font-mono tabular-nums text-[11px] text-slate-400">
              {filteredRecords.length} / {records.length}
            </span>
          </div>

          <div className="grid grid-cols-2 p-0.5 bg-[#0B0F17] border border-slate-800 rounded">
            <button
              type="button"
              onClick={() => setListFilter("conflicts")}
              className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                listFilter === "conflicts"
                  ? "bg-[#1E293B] text-amber-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Conflicts / Staged
            </button>
            <button
              type="button"
              onClick={() => setListFilter("all")}
              className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                listFilter === "all"
                  ? "bg-[#1E293B] text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              All Loaded ({records.length})
            </button>
          </div>

          <input
            type="text"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
            placeholder="Filter by name, ID, or county..."
            className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {(filteredRecords.length > 0 ? filteredRecords : records).map((rec) => {
            const isSelected = activeRecord?.id === rec.id;
            const syncSt = String(rec.raw.sync_status ?? "");
            const resSt = String(rec.raw.research_status ?? "");
            const verSt = String(rec.raw.verification_status ?? "");
            const isConf = hasRecordConflict(rec);
            const hasPreview = Boolean(researchPreviewById[rec.id]);
            const hasDet = Boolean(detVerifyById[rec.id]);
            return (
              <button
                key={rec.id}
                type="button"
                onClick={() => onSelectRecord(rec.id)}
                className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-[#161F30] border-l-2 border-l-sky-400"
                    : "hover:bg-[#111827]"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100 leading-snug line-clamp-2">
                    {rec.displayName}
                  </span>
                  {isConf && (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] font-mono text-slate-400 truncate">
                  <span>{rec.id}</span>
                  {rec.locationLabel && <span>· {rec.locationLabel}</span>}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-mono">
                  {resSt && (
                    <span className="text-slate-400">
                      res:<span className="text-slate-200">{resSt}</span>
                    </span>
                  )}
                  {syncSt && (
                    <span
                      className={
                        syncSt === "conflict" ? "text-amber-400" : "text-slate-400"
                      }
                    >
                      sync:<span className="font-semibold">{syncSt}</span>
                    </span>
                  )}
                  {verSt && (
                    <span
                      className={
                        verSt === "verified"
                          ? "text-emerald-400"
                          : verSt === "flagged"
                          ? "text-rose-400"
                          : "text-slate-400"
                      }
                    >
                      ver:{verSt}
                    </span>
                  )}
                  {hasPreview && (
                    <span className="text-sky-400 font-semibold">· staged_preview</span>
                  )}
                  {hasDet && (
                    <span className="text-emerald-400 font-semibold">· det_checked</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Workspace */}
      {activeRecord && (
        <div className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
          {/* Top Pipeline Controls */}
          <div className="p-4 border-b border-slate-800 bg-[#0F1521] space-y-3 shrink-0">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="font-display text-lg font-bold text-slate-100">
                    {activeRecord.displayName}
                  </h1>
                  <span className="font-mono text-xs text-slate-400">
                    {activeInstId}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">
                  research={String(activeRecord.raw.research_status ?? "—")} · origin=
                  {String(activeRecord.raw.research_origin ?? "—")} · sync=
                  {String(activeRecord.raw.sync_status ?? "—")} · verify=
                  {String(activeRecord.raw.verification_status ?? "—")}
                  {activeRecord.stagingRaw ? " · staging row present" : ""}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDossierDrawer((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border transition-colors cursor-pointer ${
                    showDossierDrawer
                      ? "bg-[#1E293B] border-sky-500/60 text-sky-300"
                      : "bg-[#111827] border-slate-700 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <FolderSearch className="w-3.5 h-3.5" />
                  Dossier Evidence
                  {showDossierDrawer ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onEscalateToGemini(activeRecord.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-200 bg-sky-950/50 border border-sky-800/80 rounded hover:bg-sky-900/50 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                  Open in Gemini Verifier
                </button>
              </div>
            </div>

            {/* Clearly Grouped Pipeline Stage Strip */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 pt-2 border-t border-slate-800/80">
              {/* Stage 1: Research */}
              <div className="xl:col-span-6 p-2.5 rounded bg-[#0B0F17] border border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono font-semibold text-sky-400 uppercase">
                    Stage 1 · Research Preview (Command Code / Dossier)
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useExternalSearch}
                      onChange={(e) => setUseExternalSearch(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-slate-600 bg-[#0B0F17] text-sky-500"
                    />
                    <span>
                      {useExternalSearch
                        ? "Dossiers + Web Search"
                        : "Dossiers & Corpus Only"}
                    </span>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={stage1Model}
                    onChange={(e) => setStage1Model(e.target.value)}
                    aria-label="Stage 1 Research Model"
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-sky-500"
                  >
                    {STAGE1_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={activeRecord.researcherHint}
                    onChange={(e) =>
                      onUpdateHint(activeRecord.id, e.target.value)
                    }
                    placeholder="Optional researcher note..."
                    className="flex-1 min-w-[140px] px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={handleRunStage1Research}
                    disabled={isResearching}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {isResearching ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    Preview Research
                  </button>
                  {activeResearch && (
                    <button
                      type="button"
                      onClick={handleSaveToStaging}
                      disabled={isSavingStaging || !neonConnected}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-200 bg-emerald-950/50 border border-emerald-800 rounded hover:bg-emerald-900/50 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                    >
                      {isSavingStaging ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      Save Staging
                    </button>
                  )}
                </div>
              </div>

              {/* Stage 2: Sync & Conflicts */}
              <div className="xl:col-span-3 p-2.5 rounded bg-[#0B0F17] border border-slate-800 flex flex-col justify-between gap-2">
                <div className="font-mono text-[11px] font-semibold text-amber-400 uppercase">
                  Stage 2 · Sync Decisions
                </div>
                <button
                  type="button"
                  onClick={handleApplySync}
                  disabled={isSyncing || !activeDiff || !neonConnected}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-950 bg-amber-400 rounded hover:bg-amber-300 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isSyncing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  Apply Sync to Neon
                </button>
              </div>

              {/* Stage 3: Deterministic Verify */}
              <div className="xl:col-span-3 p-2.5 rounded bg-[#0B0F17] border border-slate-800 flex flex-col justify-between gap-2">
                <div className="font-mono text-[11px] font-semibold text-emerald-400 uppercase">
                  Stage 3 · Det. Verify (0 Tokens)
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleRunDeterministicVerify(false)}
                    disabled={isVerifyingDet}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#161F30] border border-slate-700 rounded hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {isVerifyingDet ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    Audit Dossier
                  </button>
                  {activeDet && neonConnected && (
                    <button
                      type="button"
                      onClick={() => handleRunDeterministicVerify(true)}
                      disabled={isVerifyingDet}
                      className="px-2.5 py-1.5 text-xs font-medium text-emerald-300 bg-emerald-950/40 border border-emerald-800/80 rounded hover:bg-emerald-900/50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Commit
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {actionBanner && (
            <div
              className={`px-5 py-2.5 border-b text-xs flex items-center justify-between gap-3 shrink-0 ${
                actionBanner.kind === "error"
                  ? "bg-rose-950/45 border-rose-900/70 text-rose-200"
                  : actionBanner.kind === "success"
                  ? "bg-emerald-950/40 border-emerald-900/70 text-emerald-200"
                  : "bg-sky-950/40 border-sky-900/70 text-sky-200"
              }`}
            >
              <span>{actionBanner.text}</span>
              <button
                type="button"
                onClick={() => setActionBanner(null)}
                className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Body */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <div className="flex-1 min-w-0 overflow-y-auto p-5 space-y-5">
              {/* Stage 1 Validation Summary */}
              {activeResearch && (
                <section className="p-4 rounded-md border border-sky-900/60 bg-[#111827] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 text-xs">
                      <span className="font-display font-semibold text-sky-300">
                        Unsaved Stage 1 Preview
                      </span>
                      <span className="font-mono text-slate-400">
                        {activeResearch.modelUsed} ({activeResearch.providerUsed})
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          activeResearch.validation.quorumMet
                            ? "text-emerald-400"
                            : "text-amber-400"
                        }`}
                      >
                        Operators: {activeResearch.validation.operatorCount}/3
                      </span>
                      <span className="font-mono text-slate-400">
                        {activeResearch.dossierFound
                          ? "Dossier matched"
                          : "No local dossier"}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowRaw4Root((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white cursor-pointer"
                    >
                      <FileJson className="w-3.5 h-3.5" />
                      {showRaw4Root ? "Hide 4-Root JSON" : "Inspect 4-Root JSON"}
                    </button>
                  </div>

                  {(activeResearch.validation.errors.length > 0 ||
                    activeResearch.validation.warnings.length > 0) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      {activeResearch.validation.errors.length > 0 && (
                        <div className="p-3 rounded bg-rose-950/35 border border-rose-900/60 text-rose-200 space-y-1">
                          <div className="font-semibold text-rose-300">
                            Schema Errors ({activeResearch.validation.errors.length})
                          </div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {activeResearch.validation.errors.map((e, i) => (
                              <li key={i}>{e}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {activeResearch.validation.warnings.length > 0 && (
                        <div className="p-3 rounded bg-amber-950/30 border border-amber-900/60 text-amber-200 space-y-1">
                          <div className="font-semibold text-amber-300">
                            Validation Warnings ({activeResearch.validation.warnings.length})
                          </div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {activeResearch.validation.warnings.map((w, i) => (
                              <li key={i}>{w}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {showRaw4Root && (
                    <pre className="p-3 rounded bg-[#0B0F17] border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-72">
                      {JSON.stringify(activeResearch.payload4Root, null, 2)}
                    </pre>
                  )}
                </section>
              )}

              {/* Deterministic Verification Summary */}
              {activeDet && (
                <section className="p-4 rounded-md border border-emerald-900/60 bg-[#111827] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 text-xs">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      <span className="font-display font-semibold text-slate-100">
                        Deterministic Dossier &amp; Corpus Audit (0 Tokens)
                      </span>
                      <span className="font-mono text-slate-400">
                        Quorum: {activeDet.operatorCount}/3 ({activeDet.operators.join(", ") || "none"})
                      </span>
                      <span className="font-mono text-slate-400">
                        Corpus:{" "}
                        {activeDet.corpusLoaded
                          ? `${activeDet.corpusMatchesCount} match(es)`
                          : "not uploaded yet"}
                      </span>
                    </div>
                    <span
                      className={`font-mono text-xs font-semibold ${
                        activeDet.recommendedVerificationStatus === "verified"
                          ? "text-emerald-400"
                          : "text-amber-400"
                      }`}
                    >
                      Recommended: {activeDet.recommendedVerificationStatus}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800">
                      <div className="text-emerald-400 font-semibold">
                        Confirmed ({activeDet.confirmedFields.length})
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-300">
                        {activeDet.confirmedFields.join(", ") || "None"}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800">
                      <div className="text-amber-400 font-semibold">
                        Unverified ({activeDet.unverifiedFields.length})
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-300">
                        {activeDet.unverifiedFields.join(", ") || "None"}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800">
                      <div className="text-rose-400 font-semibold">
                        Contradicted ({activeDet.contradictedFields.length})
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-300">
                        {activeDet.contradictedFields.join(", ") || "None"}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* Diff & Conflicts Table */}
              <section className="rounded-md border border-slate-800 bg-[#111827] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 bg-[#0F1521] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-4 text-xs">
                    <h2 className="font-display text-sm font-semibold text-slate-100">
                      {activeResearch
                        ? "Pre-Sync Diff Preview (Canonical vs Stage 1 Output)"
                        : "Sync Diff & Open Conflicts (Canonical vs Neon Staging)"}
                    </h2>
                    {activeDiff && (
                      <div className="flex items-center gap-3 font-mono text-[11px]">
                        <span className="text-amber-400">
                          {activeDiff.conflictCount} conflict(s)
                        </span>
                        <span className="text-emerald-400">
                          {activeDiff.autoApplyCount} auto-update(s)
                        </span>
                        <span className="text-slate-400">
                          {activeDiff.unchangedCount} unchanged
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="inline-flex p-0.5 bg-[#0B0F17] border border-slate-800 rounded text-[11px]">
                      {(
                        [
                          ["changes_and_conflicts", "Conflicts & Changes"],
                          ["conflicts_only", "Conflicts Only"],
                          ["all", "All 24 Fields"],
                        ] as const
                      ).map(([mode, lbl]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setDiffFilter(mode)}
                          className={`px-2.5 py-1 rounded transition-colors cursor-pointer ${
                            diffFilter === mode
                              ? "bg-[#1E293B] text-slate-100 font-medium"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setSyncPreviewById((prev) => {
                          const next = { ...prev };
                          delete next[activeRecord.id];
                          return next;
                        });
                      }}
                      title="Refresh diff from DB"
                      className="p-1.5 text-slate-400 hover:text-slate-200 bg-[#0B0F17] border border-slate-800 rounded cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isLoadingDiff && !activeDiff ? (
                  <div className="p-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                    Computing field-level sync diff...
                  </div>
                ) : visibleDiffFields.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400 space-y-2">
                    <p>
                      No fields match the selected filter view. Run{" "}
                      <span className="text-sky-300 font-medium">
                        Run Stage 1 Research (Preview)
                      </span>{" "}
                      above or switch to{" "}
                      <span className="text-slate-200 font-medium">All 24 Fields</span>.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80">
                    {visibleDiffFields.map((field) => {
                      const sel = currentResMap[field.column];
                      const isEditing = editingColumn === field.column;
                      const fieldSources =
                        activeResearch?.sourcesByColumn?.[field.column] ?? [];
                      const detVerdict = activeDet?.fieldVerdicts?.[field.column];

                      const isLockedField = field.classification === "locked";
                      const statusColor = isLockedField
                        ? "text-emerald-400"
                        : field.classification === "conflict"
                        ? "text-amber-400"
                        : field.classification === "auto_fill" ||
                          field.classification === "auto_upgrade"
                        ? "text-emerald-400"
                        : "text-slate-400";

                      return (
                        <div
                          key={field.column}
                          className={`p-4 space-y-3 ${
                            isLockedField
                              ? "bg-emerald-950/10"
                              : field.classification === "conflict"
                              ? "bg-amber-950/10"
                              : "bg-[#111827]"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-3 flex-wrap">
                              <span className="font-mono text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5">
                                {isLockedField && (
                                  <Lock className="w-3 h-3 text-emerald-400 shrink-0" />
                                )}
                                {field.column}
                              </span>
                              <span className={`font-mono text-[11px] font-semibold uppercase ${statusColor}`}>
                                {isLockedField
                                  ? "LOCKED (SKIPPED)"
                                  : field.classification.replace("_", " ")}
                              </span>
                              {detVerdict && (
                                <span
                                  className={`font-mono text-[11px] ${
                                    detVerdict.status === "confirmed"
                                      ? "text-emerald-400"
                                      : detVerdict.status === "contradicted"
                                      ? "text-rose-400"
                                      : "text-slate-400"
                                  }`}
                                >
                                  det:{detVerdict.status}
                                </span>
                              )}
                              {!isLockedField && sel && (
                                <span className="font-mono text-[11px] text-sky-300">
                                  Decision: {sel.choice.replace(/_/g, " ")}
                                </span>
                              )}
                            </div>

                            {isLockedField ? (
                              <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-emerald-400/90">
                                <Lock className="w-3 h-3" />
                                <span>Protected · Unlock in Geo &amp; Logos</span>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFieldResolution(field.column, {
                                      choice: "use_staged",
                                    })
                                  }
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                                    sel?.choice === "use_staged"
                                      ? "bg-emerald-600 border-emerald-500 text-white"
                                      : "bg-[#0B0F17] border-slate-700 text-slate-300 hover:border-slate-500"
                                  }`}
                                >
                                  Use Staged
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFieldResolution(field.column, {
                                      choice: "keep_canonical",
                                    })
                                  }
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                                    sel?.choice === "keep_canonical"
                                      ? "bg-slate-600 border-slate-400 text-white"
                                      : "bg-[#0B0F17] border-slate-700 text-slate-300 hover:border-slate-500"
                                  }`}
                                >
                                  Keep Canonical
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingColumn(field.column);
                                    setEditingDraft(
                                      sel?.editedRaw ??
                                        formatDiffVal(
                                          field.stagedValue ?? field.canonicalValue
                                        )
                                    );
                                  }}
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                                    sel?.choice === "edited"
                                      ? "bg-sky-600 border-sky-500 text-white"
                                      : "bg-[#0B0F17] border-slate-700 text-slate-300 hover:border-slate-500"
                                  }`}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFieldResolution(field.column, {
                                      choice: "route_re_research",
                                    })
                                  }
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                                    sel?.choice === "route_re_research"
                                      ? "bg-amber-600 border-amber-500 text-white"
                                      : "bg-[#0B0F17] border-slate-700 text-slate-300 hover:border-slate-500"
                                  }`}
                                >
                                  <RotateCcw className="w-3 h-3 inline mr-1" />
                                  Re-Research
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onEscalateToGemini(activeRecord.id, field.column)
                                  }
                                  className="px-2.5 py-1 text-[11px] font-medium rounded border bg-sky-950/50 border-sky-800 text-sky-300 hover:bg-sky-900/60 transition-colors cursor-pointer"
                                >
                                  <ArrowRight className="w-3 h-3 inline mr-1" />
                                  Escalate to Gemini
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                            <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800/90">
                              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">
                                Canonical (Neon DB)
                              </div>
                              <pre className="font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                                {formatDiffVal(field.canonicalValue) || "(empty)"}
                              </pre>
                            </div>

                            <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800/90">
                              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">
                                {sel?.choice === "edited"
                                  ? "Manual Override Value"
                                  : "Staged / Researched Value"}
                              </div>
                              <pre className="font-mono text-[11px] text-slate-100 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                                {sel?.choice === "edited"
                                  ? sel.editedRaw || "(empty)"
                                  : formatDiffVal(field.stagedValue) || "(empty)"}
                              </pre>
                            </div>
                          </div>

                          {isEditing && (
                            <div className="p-3 rounded bg-[#0B0F17] border border-sky-700/70 space-y-2">
                              <textarea
                                rows={3}
                                value={editingDraft}
                                onChange={(e) => setEditingDraft(e.target.value)}
                                className="w-full p-2 text-xs font-mono bg-[#111827] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-sky-500"
                              />
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingColumn(null)}
                                  className="px-3 py-1 text-xs text-slate-300 bg-slate-800 rounded cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFieldResolution(field.column, {
                                      choice: "edited",
                                      editedRaw: editingDraft,
                                    });
                                    setEditingColumn(null);
                                  }}
                                  className="px-3 py-1 text-xs font-semibold text-white bg-sky-600 rounded hover:bg-sky-500 cursor-pointer"
                                >
                                  Apply Manual Value
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>
                              {field.reason}
                              {field.existingConflictNote &&
                                field.existingConflictNote !== field.reason && (
                                  <span className="text-amber-300 ml-2">
                                    ({field.existingConflictNote})
                                  </span>
                                )}
                            </span>
                            {fieldSources.length > 0 && (
                              <div className="flex flex-wrap items-center gap-2">
                                {fieldSources
                                  .filter(isSafeHttpUrl)
                                  .slice(0, 3)
                                  .map((u, idx) => (
                                    <a
                                      key={idx}
                                      href={u}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-mono"
                                    >
                                      Source {idx + 1}
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Right Dossier Evidence Drawer */}
            {showDossierDrawer && (
              <aside className="w-96 shrink-0 border-l border-slate-800 bg-[#0F1521] flex flex-col min-h-0">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <span className="font-display text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Unpacked Dossier Evidence
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {activeInstId}
                  </span>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
                  {dossierLoading ? (
                    <div className="flex items-center gap-2 text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                      Loading dossier.json...
                    </div>
                  ) : !dossierData ? (
                    <p className="text-slate-400">
                      No local dossier found at{" "}
                      <span className="font-mono">
                        data/evidence/institutions/{activeInstId}/dossier.json
                      </span>
                      .
                    </p>
                  ) : (
                    <>
                      {Array.isArray(dossierData.cached_files_index) &&
                        dossierData.cached_files_index.length > 0 && (
                          <div className="space-y-2">
                            <h3 className="font-semibold text-slate-200">
                              Cached Pages (
                              {dossierData.cached_files_index.length})
                            </h3>
                            <div className="space-y-1.5">
                              {(
                                dossierData.cached_files_index as Array<
                                  Record<string, unknown>
                                >
                              ).map((cf, i) => {
                                const fn = String(cf.filename ?? "");
                                return (
                                  <div
                                    key={i}
                                    className="p-2 rounded bg-[#0B0F17] border border-slate-800 space-y-1"
                                  >
                                    <div className="font-mono text-[11px] text-sky-300 truncate">
                                      {String(cf.url ?? fn)}
                                    </div>
                                    {Boolean(cf.excerpt) && (
                                      <p className="text-[11px] text-slate-400 line-clamp-2">
                                        {stringifyFieldValue(cf.excerpt)}
                                      </p>
                                    )}
                                    {fn && (
                                      <button
                                        type="button"
                                        onClick={() => handleLoadSnippet(fn)}
                                        className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
                                      >
                                        Read cached snippet ({fn})
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                      {cachedSnippet && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-emerald-300 font-mono text-[11px]">
                            <span>{cachedSnippet.filename}</span>
                            <button
                              type="button"
                              onClick={() => setCachedSnippet(null)}
                              className="text-slate-400 hover:text-white cursor-pointer"
                            >
                              Close
                            </button>
                          </div>
                          <pre className="p-2.5 rounded bg-[#0B0F17] border border-emerald-900/60 text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-60 overflow-y-auto">
                            {cachedSnippet.content}
                          </pre>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <h3 className="font-semibold text-slate-200">
                          Extracted Facts
                        </h3>
                        <pre className="p-2.5 rounded bg-[#0B0F17] border border-slate-800 text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-96 overflow-y-auto">
                          {JSON.stringify(
                            dossierData.extracted_facts ?? dossierData,
                            null,
                            2
                          )}
                        </pre>
                      </div>
                    </>
                  )}
                </div>
              </aside>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
