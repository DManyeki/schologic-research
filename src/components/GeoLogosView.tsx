import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Lock,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import type {
  ColumnVerifyCheck,
  GeoCandidateOption,
  GeoLogoCohort,
  GeoLogoOverviewPayload,
  GeoLogoRowItem,
  GeoResearchCandidate,
  LogoCandidateItem,
  LogoOptimizationPreview,
} from "../types";

interface GeoLogosViewProps {
  neonAuthHeader: Record<string, string>;
  onGoToConnect: () => void;
  onRefreshNeonStatus: () => void;
}

const COHORT_TABS: Array<{
  id: GeoLogoCohort;
  step: string;
  label: string;
  shortDesc: string;
}> = [
  {
    id: "staged_sync",
    step: "01",
    label: "Staged & Dossier Sync",
    shortDesc: "Promote validated pre-existing geo & location",
  },
  {
    id: "needs_research",
    step: "02",
    label: "Research Missing Geo",
    shortDesc: "Command Code (1-req search) & Gemini Maps for gaps",
  },
  {
    id: "logos",
    step: "03",
    label: "Logos & Bucket",
    shortDesc: "WebP <=512px / SVG optimize & S3 self-host",
  },
  {
    id: "verify_lock",
    step: "04",
    label: "Verify & Lock",
    shortDesc: "Verify columns & freeze in locked_fields",
  },
  {
    id: "locked_archive",
    step: "05",
    label: "Locked Archive",
    shortDesc: "Protected columns skipped by future runs",
  },
];

const RESEARCH_MODELS: Array<{
  id: string;
  label: string;
  provider: "commandcode" | "gemini";
}> = [
  {
    id: "deepseek/deepseek-v4.1-flash",
    label: "Command Code · DeepSeek v4.1 Flash (Default)",
    provider: "commandcode",
  },
  {
    id: "stealth/glyph-cluster:free",
    label: "Command Code · Glyph Cluster Free",
    provider: "commandcode",
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Maps Grounding)",
    provider: "gemini",
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export const GeoLogosView: React.FC<GeoLogosViewProps> = ({
  neonAuthHeader,
  onGoToConnect,
  onRefreshNeonStatus,
}) => {
  const [overview, setOverview] = useState<GeoLogoOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeCohort, setActiveCohort] = useState<GeoLogoCohort>("staged_sync");
  const [searchQuery, setSearchQuery] = useState("");
  const [stagedFilter, setStagedFilter] = useState<"all" | "pass" | "flagged" | "multi">("all");
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());

  const [banner, setBanner] = useState<{
    kind: "success" | "error" | "info";
    text: string;
    action?: { label: string; onClick: () => void };
  } | null>(null);

  // Phase 1 Staged Sync state
  const [isSyncingBatch, setIsSyncingBatch] = useState(false);
  const [syncIncludeLocation, setSyncIncludeLocation] = useState(true);
  const [lastSyncReceipt, setLastSyncReceipt] = useState<{
    syncedCount: number;
    geoUpdatedCount: number;
    locationUpdatedCount: number;
    failedCount: number;
    expanded: boolean;
    items: Array<{
      institutionId: string;
      institutionName: string;
      updatedColumns: string[];
      mapsUrl?: string | null;
      lat?: number | null;
      lng?: number | null;
      location?: string | null;
    }>;
  } | null>(null);

  // Phase 2 Live Research state (Command Code DeepSeek default + 2 alternatives)
  const [researchModel, setResearchModel] = useState("deepseek/deepseek-v4.1-flash");
  const [researchHint, setResearchHint] = useState("");
  const [researchingIds, setResearchingIds] = useState<Set<string>>(new Set());
  const [researchById, setResearchById] = useState<
    Record<string, GeoResearchCandidate>
  >({});
  const [activeCandidateIdByRow, setActiveCandidateIdByRow] = useState<
    Record<string, string>
  >({});
  const [isSavingCandidateSelection, setIsSavingCandidateSelection] = useState(false);
  const [batchResearchProgress, setBatchResearchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const batchStopRef = useRef(false);

  // Editable geo/location draft for selected row in Inspector
  const [draftMapsUrl, setDraftMapsUrl] = useState("");
  const [draftLat, setDraftLat] = useState("");
  const [draftLng, setDraftLng] = useState("");
  const [draftAddress, setDraftAddress] = useState("");
  const [draftLocation, setDraftLocation] = useState("");
  const [draftApplyLocation, setDraftApplyLocation] = useState(false);
  const [isApplyingGeo, setIsApplyingGeo] = useState(false);

  // Phase 3 Logo Discovery, Optimization & Hosting state
  const [scrapedLogosById, setScrapedLogosById] = useState<
    Record<string, LogoCandidateItem[]>
  >({});
  const [isDiscoveringLogos, setIsDiscoveringLogos] = useState(false);
  const [customLogoUrl, setCustomLogoUrl] = useState("");
  const [uploadedLogoDataUrl, setUploadedLogoDataUrl] = useState<string | null>(
    null
  );
  const [logoPreviewById, setLogoPreviewById] = useState<
    Record<string, LogoOptimizationPreview>
  >({});
  const [isPreviewingLogo, setIsPreviewingLogo] = useState(false);
  const [isHostingLogo, setIsHostingLogo] = useState(false);
  const [batchLogoProgress, setBatchLogoProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Phase 4 Verification & Locking state
  const [verifyColumns, setVerifyColumns] = useState<{
    geo: boolean;
    location: boolean;
    logo_url: boolean;
  }>({ geo: true, location: true, logo_url: true });
  const [isVerifyingLock, setIsVerifyingLock] = useState(false);
  const [verifyChecksById, setVerifyChecksById] = useState<
    Record<string, ColumnVerifyCheck[]>
  >({});

  // Unlock escape hatch state
  const [unlockTargetCol, setUnlockTargetCol] = useState<string | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [isUnlocking, setIsUnlocking] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/geo-logo/overview", {
        headers: neonAuthHeader,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to load Geo & Logos overview.");
      }
      const payload = data as GeoLogoOverviewPayload;
      setOverview(payload);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to load pipeline overview."
      );
    } finally {
      setLoading(false);
    }
  }, [neonAuthHeader]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const cohortRows = useMemo(() => {
    if (!overview) return [];
    const q = searchQuery.trim().toLowerCase();
    return overview.rows.filter((row) => {
      if (!row.cohorts.includes(activeCohort)) return false;
      if (activeCohort === "staged_sync") {
        if (
          stagedFilter === "pass" &&
          (row.stagedCandidate?.validationStatus !== "pass" ||
            row.hasMultipleCandidates)
        ) {
          return false;
        }
        if (
          stagedFilter === "flagged" &&
          row.stagedCandidate?.validationStatus === "pass"
        ) {
          return false;
        }
        if (stagedFilter === "multi" && !row.hasMultipleCandidates) {
          return false;
        }
      }
      if (q) {
        const hay = `${row.name} ${row.county} ${row.town} ${row.location} ${row.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [overview, activeCohort, searchQuery, stagedFilter]);

  const selectedRow: GeoLogoRowItem | null = useMemo(() => {
    if (!cohortRows.length) return null;
    return cohortRows.find((r) => r.id === selectedRowId) ?? cohortRows[0];
  }, [cohortRows, selectedRowId]);

  const getRowGeoCandidates = useCallback(
    (row: GeoLogoRowItem): GeoCandidateOption[] => {
      const fresh = researchById[row.id];
      if (fresh && fresh.geoCandidates && fresh.geoCandidates.length > 0) {
        return fresh.geoCandidates;
      }
      return row.geoCandidates ?? [];
    },
    [researchById]
  );

  const getRowActiveCandidate = useCallback(
    (row: GeoLogoRowItem): GeoCandidateOption | null => {
      const cands = getRowGeoCandidates(row);
      if (cands.length === 0) return null;
      const pickedId =
        activeCandidateIdByRow[row.id] ??
        researchById[row.id]?.selectedCandidateId ??
        row.selectedCandidateId;
      if (pickedId) {
        const match = cands.find((c) => c.id === pickedId);
        if (match) return match;
      }
      return cands[0];
    },
    [getRowGeoCandidates, activeCandidateIdByRow, researchById]
  );

  const getRowHasMultipleCandidates = useCallback(
    (row: GeoLogoRowItem): boolean => {
      const fresh = researchById[row.id];
      if (fresh) {
        return fresh.candidateResolution === "needs_selection";
      }
      return row.hasMultipleCandidates;
    },
    [researchById]
  );

  // Clear checked selection when switching cohorts
  useEffect(() => {
    setCheckedIds(new Set());
    setUnlockTargetCol(null);
    setUnlockReason("");
  }, [activeCohort]);

  // Sync inspector editable draft when selected row, fresh research, or manually selected candidate changes
  useEffect(() => {
    if (!selectedRow) return;
    const researched = researchById[selectedRow.id];
    const activeCand = getRowActiveCandidate(selectedRow);
    const srcGeo =
      activeCohort === "staged_sync" || activeCohort === "needs_research"
        ? activeCand?.geo ??
          researched?.geo ??
          selectedRow.stagedCandidate?.geo ??
          selectedRow.geo
        : selectedRow.geo;

    setDraftMapsUrl(String(srcGeo?.maps_url ?? ""));
    setDraftLat(
      srcGeo?.lat !== undefined && srcGeo?.lat !== null
        ? String(srcGeo.lat)
        : srcGeo?.latitude !== undefined && srcGeo?.latitude !== null
        ? String(srcGeo.latitude)
        : ""
    );
    setDraftLng(
      srcGeo?.lng !== undefined && srcGeo?.lng !== null
        ? String(srcGeo.lng)
        : srcGeo?.longitude !== undefined && srcGeo?.longitude !== null
        ? String(srcGeo.longitude)
        : ""
    );
    setDraftAddress(String(srcGeo?.formatted_address ?? ""));

    const proposedLoc =
      activeCohort === "staged_sync" || activeCohort === "needs_research"
        ? activeCand?.proposedLocation ??
          researched?.proposedLocation ??
          selectedRow.stagedCandidate?.proposedLocation ??
          selectedRow.location
        : selectedRow.location;
    setDraftLocation(proposedLoc || "");
    setDraftApplyLocation(
      Boolean(
        !selectedRow.locationLocked &&
          (activeCohort === "staged_sync" || activeCohort === "needs_research") &&
          (activeCand?.proposedLocation ||
            researched?.proposedLocation ||
            selectedRow.stagedCandidate?.proposedLocation)
      )
    );
    setCustomLogoUrl("");
    setUploadedLogoDataUrl(null);
    setUnlockTargetCol(null);
  }, [selectedRow, activeCohort, researchById, activeCandidateIdByRow, getRowActiveCandidate]);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    const cap = cohortRows.slice(0, 60);
    const allSelected =
      cap.length > 0 && cap.every((r) => checkedIds.has(r.id));
    if (allSelected) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(cap.map((r) => r.id)));
    }
  };

  // --- Phase 1: Batch or Single Staged/Dossier Sync ---
  const handleSyncStagedRows = async (rowsToSync: GeoLogoRowItem[]) => {
    if (!overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Connect & sign in to Neon in Connect & Queue before writing synced columns.",
      });
      return;
    }
    const items = rowsToSync
      .filter((r) => {
        const activeCand = getRowActiveCandidate(r);
        return Boolean((activeCand || r.stagedCandidate) && (!r.geoLocked || !r.locationLocked));
      })
      .map((r) => {
        const activeCand = getRowActiveCandidate(r);
        const geoToSend = activeCand?.geo ?? r.stagedCandidate?.geo;
        const locToSend = activeCand?.proposedLocation ?? r.stagedCandidate?.proposedLocation ?? null;
        const sourceToSend = activeCand?.source ?? r.stagedCandidate?.source ?? "staged_sync";
        const shouldSendGeo = Boolean(!r.geoLocked && !r.isGeoComplete && geoToSend && Object.keys(geoToSend).length > 0);
        const shouldSendLocation = Boolean(
          syncIncludeLocation &&
            !r.locationLocked &&
            !r.hasCleanLocation &&
            locToSend
        );
        return {
          institutionId: r.id,
          geo: shouldSendGeo ? geoToSend : undefined,
          location: shouldSendLocation ? locToSend : null,
          applyLocation: shouldSendLocation,
          source: sourceToSend,
        };
      })
      .filter((it) => Boolean(it.geo || it.applyLocation));

    if (items.length === 0) {
      setBanner({
        kind: "info",
        text: "No unlocked rows with staged/dossier geo candidates selected.",
      });
      return;
    }

    setIsSyncingBatch(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/sync-staged", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Staged sync failed.");
      const allResults = Array.isArray(data.results)
        ? (data.results as Array<{
            institutionId: string;
            institutionName?: string;
            ok: boolean;
            updatedColumns?: string[];
            mapsUrl?: string | null;
            lat?: number | null;
            lng?: number | null;
            location?: string | null;
            error?: string;
          }>)
        : [];
      const failedItems = allResults.filter((x) => !x.ok);
      const syncedItems = allResults.filter(
        (x) => x.ok && Array.isArray(x.updatedColumns) && x.updatedColumns.length > 0
      );
      const failed = failedItems.length;
      const sampleErr =
        data.sampleError || failedItems.find((x) => x.error)?.error || "";
      const syncedCount = Number(data.syncedCount ?? syncedItems.length);
      const geoUpdatedCount = Number(
        data.geoUpdatedCount ??
          syncedItems.filter((x) => x.updatedColumns?.includes("geo")).length
      );
      const locationUpdatedCount = Number(
        data.locationUpdatedCount ??
          syncedItems.filter((x) => x.updatedColumns?.includes("location")).length
      );

      if (syncedItems.length > 0) {
        setLastSyncReceipt({
          syncedCount,
          geoUpdatedCount,
          locationUpdatedCount,
          failedCount: failed,
          expanded: false,
          items: syncedItems.map((x) => ({
            institutionId: x.institutionId,
            institutionName: x.institutionName || x.institutionId,
            updatedColumns: x.updatedColumns ?? [],
            mapsUrl: x.mapsUrl,
            lat: x.lat,
            lng: x.lng,
            location: x.location,
          })),
        });
      }

      setBanner({
        kind:
          failed > 0 && syncedCount === 0
            ? "error"
            : failed > 0 || data.schemaCacheNote
            ? "info"
            : "success",
        text: data.schemaCacheNote
          ? `Synced ${syncedCount} institution(s) (${geoUpdatedCount} geo, ${locationUpdatedCount} location). ${data.schemaCacheNote}`
          : `Synced ${syncedCount} institution(s) (${geoUpdatedCount} geo, ${locationUpdatedCount} location) from Neon staging & local dossiers${
              failed > 0
                ? ` (${failed} failed${sampleErr ? `: ${sampleErr}` : ""})`
                : ""
            }. Locked columns were preserved.`,
      });
      setCheckedIds(new Set());
      await loadOverview();
      onRefreshNeonStatus();
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Staged sync failed.",
      });
    } finally {
      setIsSyncingBatch(false);
    }
  };

  // --- Phase 2: Column-Scoped Research (Command Code 1-Req Search / Gemini Maps Grounding) ---
  const runResearchForRow = async (
    row: GeoLogoRowItem,
    hint?: string
  ): Promise<GeoResearchCandidate | null> => {
    setResearchingIds((prev) => new Set(prev).add(row.id));
    try {
      const res = await fetch("/api/geo-logo/research-geo", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institution: {
            id: row.id,
            name: row.name,
            county: row.county,
            town: row.town,
            website: row.website,
            location: row.location,
          },
          model: researchModel,
          researcherHint: hint?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Targeted research failed.");
      }
      const cand = data.candidate as GeoResearchCandidate;
      setResearchById((prev) => ({ ...prev, [row.id]: cand }));
      if (cand.selectedCandidateId) {
        setActiveCandidateIdByRow((prev) => ({
          ...prev,
          [row.id]: cand.selectedCandidateId as string,
        }));
      }
      return cand;
    } catch (err) {
      setBanner({
        kind: "error",
        text: `${row.name}: ${
          err instanceof Error ? err.message : "Research failed."
        }`,
      });
      return null;
    } finally {
      setResearchingIds((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  };

  const handleSingleResearch = async (row: GeoLogoRowItem, hint?: string) => {
    setBanner(null);
    const cand = await runResearchForRow(row, hint);
    if (!cand) return;

    if (cand.targetedFields.length === 0) {
      setBanner({
        kind: "info",
        text: `${row.name}: All unlocked columns (geo, location, logo_url) are already complete or clean — skipped research.`,
      });
      return;
    }

    if (cand.savedToStaging) {
      await loadOverview();
      onRefreshNeonStatus();
    }

    const searchTag =
      cand.searchProviderUsed === "none"
        ? "dossier only"
        : cand.searchProviderUsed;
    const multiNote =
      cand.candidateResolution === "needs_selection"
        ? ` Found ${cand.geoCandidates.length} candidates — choose one in the inspector.`
        : "";
    const stagingNote = cand.savedToStaging
      ? " Saved to Neon staging."
      : cand.stagingSaveNote
      ? ` ${cand.stagingSaveNote}`
      : "";

    setBanner({
      kind: cand.validationStatus === "pass" ? "success" : "info",
      text: `${row.name}: Researched [${cand.targetedFields.join(", ")}] via ${cand.modelUsed} (${searchTag}) → ${cand.validationStatus.toUpperCase()}.${multiNote}${stagingNote}`,
      action:
        activeCohort === "needs_research" && cand.savedToStaging
          ? {
              label: "Open in 01 Staged & Dossier Sync →",
              onClick: () => {
                setSelectedRowId(row.id);
                setActiveCohort("staged_sync");
              },
            }
          : undefined,
    });
  };

  const handleBatchResearch = async () => {
    const targets = cohortRows.filter((r) => checkedIds.has(r.id)).slice(0, 20);
    if (targets.length === 0) return;
    batchStopRef.current = false;
    setBatchResearchProgress({ current: 0, total: targets.length });
    setBanner(null);
    let grounded = 0;
    let multiCount = 0;
    let savedCount = 0;
    let processedCount = 0;

    for (let i = 0; i < targets.length; i++) {
      if (batchStopRef.current) break;
      const row = targets[i];
      setSelectedRowId(row.id);
      setBatchResearchProgress({ current: i + 1, total: targets.length });
      const res = await runResearchForRow(row);
      processedCount++;
      if (res) {
        if (res.validationStatus === "pass") grounded++;
        if (res.candidateResolution === "needs_selection") multiCount++;
        if (res.savedToStaging) savedCount++;
      }
    }

    setBatchResearchProgress(null);
    if (savedCount > 0) {
      await loadOverview();
      onRefreshNeonStatus();
    }
    setBanner({
      kind: "success",
      text: `Research ${
        batchStopRef.current ? "stopped" : "finished"
      } (${processedCount}/${targets.length} processed · ${grounded} clean pass · ${multiCount} multi-candidate · ${savedCount} saved to staging).`,
      action:
        activeCohort === "needs_research" && savedCount > 0
          ? {
              label: "Open in 01 Staged & Dossier Sync →",
              onClick: () => setActiveCohort("staged_sync"),
            }
          : undefined,
    });
  };

  const handleSaveCandidateSelectionToStaging = async (
    row: GeoLogoRowItem,
    cand: GeoCandidateOption
  ) => {
    if (!overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Sign in to Neon in Connect & Queue before saving candidate choices to staging.",
      });
      return;
    }
    setIsSavingCandidateSelection(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/select-candidate", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: row.id,
          candidateId: cand.id,
          geo: cand.geo,
          location: cand.proposedLocation ?? null,
          applyLocation: Boolean(cand.proposedLocation && !row.locationLocked),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to save candidate choice.");
      }
      setActiveCandidateIdByRow((prev) => ({ ...prev, [row.id]: cand.id }));
      setResearchById((prev) => {
        if (!prev[row.id]) return prev;
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setBanner({
        kind: "success",
        text: `Selected "${cand.label}" for "${row.name}" in Neon staging. Multi-candidate flag cleared — ready to sync.`,
      });
      await loadOverview();
      onRefreshNeonStatus();
    } catch (err) {
      setBanner({
        kind: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to save candidate choice.",
      });
    } finally {
      setIsSavingCandidateSelection(false);
    }
  };

  const handleApplyDraftGeo = async () => {
    if (!selectedRow) return;
    if (!overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Sign in to Neon in Connect & Queue before committing geo/location updates.",
      });
      return;
    }
    setIsApplyingGeo(true);
    setBanner(null);
    try {
      const researched = researchById[selectedRow.id];
      const activeCand = getRowActiveCandidate(selectedRow);
      const hasAnyDraftGeo = Boolean(
        draftMapsUrl.trim() ||
          draftLat.trim() ||
          draftLng.trim() ||
          draftAddress.trim()
      );
      const baseGeo =
        activeCohort === "staged_sync" || activeCohort === "needs_research"
          ? activeCand?.geo ??
            researched?.geo ??
            selectedRow.stagedCandidate?.geo ??
            selectedRow.geo
          : selectedRow.geo;
      const geoPayload: Record<string, unknown> = {
        ...baseGeo,
        maps_url: draftMapsUrl.trim() || null,
        lat: draftLat.trim() ? Number(draftLat.trim()) : null,
        lng: draftLng.trim() ? Number(draftLng.trim()) : null,
        formatted_address: draftAddress.trim() || null,
      };

      const res = await fetch("/api/geo-logo/apply-geo", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: selectedRow.id,
          geo: !selectedRow.geoLocked && hasAnyDraftGeo ? geoPayload : undefined,
          location: draftApplyLocation ? draftLocation.trim() : null,
          applyLocation: Boolean(
            draftApplyLocation && !selectedRow.locationLocked && draftLocation.trim()
          ),
          source:
            researched?.passUsed ||
            activeCand?.source ||
            selectedRow.stagedCandidate?.source ||
            "manual",
          evidenceUrl: draftMapsUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save geo/location.");
      setBanner({
        kind: "success",
        text: `Saved ${(data.updatedColumns as string[]).join(", ") || "changes"} for "${selectedRow.name}".`,
      });
      await loadOverview();
      onRefreshNeonStatus();
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to save geo/location.",
      });
    } finally {
      setIsApplyingGeo(false);
    }
  };

  // --- Phase 3: Logo Discovery, Preview & S3 Bucket Self-Hosting ---
  const handleDiscoverWebsiteLogos = async (row: GeoLogoRowItem) => {
    if (!row.website) {
      setBanner({
        kind: "info",
        text: `"${row.name}" has no official website URL to scan.`,
      });
      return;
    }
    setIsDiscoveringLogos(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/discover-logos", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({ website: row.website }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Website logo scan failed.");
      const found = Array.isArray(data.candidates)
        ? (data.candidates as LogoCandidateItem[])
        : [];
      setScrapedLogosById((prev) => ({ ...prev, [row.id]: found }));
      setBanner({
        kind: "info",
        text: `Found ${found.length} logo candidate(s) on ${row.website}.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Website scan failed.",
      });
    } finally {
      setIsDiscoveringLogos(false);
    }
  };

  const handlePreviewLogo = async (
    instId: string,
    opts: { sourceUrl?: string; uploadedDataUrl?: string }
  ) => {
    setIsPreviewingLogo(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/preview-logo", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: instId,
          ...opts,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Logo optimization preview failed.");
      setLogoPreviewById((prev) => ({
        ...prev,
        [instId]: data.preview as LogoOptimizationPreview,
      }));
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Logo preview failed.",
      });
    } finally {
      setIsPreviewingLogo(false);
    }
  };

  const handleHostLogo = async (
    row: GeoLogoRowItem,
    opts: { sourceUrl?: string; uploadedDataUrl?: string }
  ) => {
    if (!overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Sign in to Neon before updating logo_url.",
      });
      return false;
    }
    if (!overview?.readiness.s3Configured) {
      setBanner({
        kind: "error",
        text: `S3-compatible bucket not configured. Add ${overview?.readiness.s3MissingVars.join(", ")} in Settings > Secrets.`,
      });
      return false;
    }
    setIsHostingLogo(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/host-logo", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: row.id,
          ...opts,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Bucket upload failed.");
      setLogoPreviewById((prev) => ({
        ...prev,
        [row.id]: data.preview as LogoOptimizationPreview,
      }));
      setBanner({
        kind: "success",
        text: `Uploaded ${data.preview?.format?.toUpperCase()} (${formatBytes(
          data.preview?.optimizedBytes ?? 0
        )}) for "${row.name}" to bucket and updated logo_url.`,
      });
      await loadOverview();
      onRefreshNeonStatus();
      return true;
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Logo upload failed.",
      });
      return false;
    } finally {
      setIsHostingLogo(false);
    }
  };

  const handleBatchHostLogos = async () => {
    const targets = cohortRows.filter((r) => checkedIds.has(r.id)).slice(0, 25);
    if (targets.length === 0) return;
    if (!overview?.readiness.s3Configured || !overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Both Neon connection and S3 bucket secrets must be configured before batch hosting logos.",
      });
      return;
    }
    setBatchLogoProgress({ current: 0, total: targets.length });
    setBanner(null);
    let okCount = 0;
    let skipCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const row = targets[i];
      setSelectedRowId(row.id);
      setBatchLogoProgress({ current: i + 1, total: targets.length });
      const cleanCand = row.logoCandidates.find((c) => !c.rejectedReason);
      if (!cleanCand) {
        skipCount++;
        continue;
      }
      const res = await fetch("/api/geo-logo/host-logo", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: row.id,
          sourceUrl: cleanCand.url,
        }),
      }).catch(() => null);
      if (res && res.ok) okCount++;
      else skipCount++;
    }

    setBatchLogoProgress(null);
    setCheckedIds(new Set());
    await loadOverview();
    onRefreshNeonStatus();
    setBanner({
      kind: okCount > 0 ? "success" : "info",
      text: `Batch logo self-hosting complete: ${okCount} uploaded to bucket, ${skipCount} skipped/no clean candidate.`,
    });
  };

  const handleManualFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedRow) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      if (dataUrl) {
        setUploadedLogoDataUrl(dataUrl);
        handlePreviewLogo(selectedRow.id, { uploadedDataUrl: dataUrl });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  // --- Phase 4: Verify & Lock Columns ---
  const handleVerifyAndLock = async (
    ids: string[],
    lockPassing: boolean
  ) => {
    if (ids.length === 0) return;
    if (!overview?.readiness.neonConnected) {
      setBanner({
        kind: "error",
        text: "Sign in to Neon before running verification & locking.",
      });
      return;
    }
    const cols: Array<"geo" | "location" | "logo_url"> = [];
    if (verifyColumns.geo) cols.push("geo");
    if (verifyColumns.location) cols.push("location");
    if (verifyColumns.logo_url) cols.push("logo_url");
    if (cols.length === 0) {
      setBanner({
        kind: "info",
        text: "Select at least one column (geo, location, or logo_url) to verify.",
      });
      return;
    }

    setIsVerifyingLock(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/verify-and-lock", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionIds: ids,
          columns: cols,
          lockPassing,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Verification failed.");

      const rawResults = (data.results ?? []) as Array<{
        institutionId: string;
        ok: boolean;
        checks: ColumnVerifyCheck[];
        error?: string;
      }>;
      const nextChecks: Record<string, ColumnVerifyCheck[]> = {};
      for (const r of rawResults) {
        nextChecks[r.institutionId] = r.checks;
      }
      const failedItems = rawResults.filter((r) => !r.ok);
      const sampleErr =
        data.sampleError || failedItems.find((r) => r.error)?.error || "";
      setVerifyChecksById((prev) => ({ ...prev, ...nextChecks }));
      setCheckedIds(new Set());
      await loadOverview();
      onRefreshNeonStatus();
      setBanner({
        kind: failedItems.length > 0 ? "error" : "success",
        text:
          failedItems.length > 0
            ? `Verification completed with ${failedItems.length} failed row(s)${
                sampleErr ? `: ${sampleErr}` : "."
              }`
            : lockPassing
            ? `Verified ${ids.length} row(s) and permanently locked ${data.totalLockedColumns ?? 0} passing column(s) in locked_fields.`
            : `Verified ${ids.length} row(s) across [${cols.join(", ")}] without locking yet.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Verification failed.",
      });
    } finally {
      setIsVerifyingLock(false);
    }
  };

  // --- Explicit Unlock Escape Hatch ---
  const handleUnlockColumn = async (row: GeoLogoRowItem, col: string) => {
    setIsUnlocking(true);
    setBanner(null);
    try {
      const res = await fetch("/api/geo-logo/unlock-column", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...neonAuthHeader },
        body: JSON.stringify({
          institutionId: row.id,
          column: col,
          reason: unlockReason.trim() || "Manual operator unlock",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to unlock column.");
      setUnlockTargetCol(null);
      setUnlockReason("");
      setBanner({
        kind: "info",
        text: `Unlocked "${col}" on "${row.name}". It is now eligible for sync/research/verification again.`,
      });
      await loadOverview();
      onRefreshNeonStatus();
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Unlock failed.",
      });
    } finally {
      setIsUnlocking(false);
    }
  };

  const mergedLogoCandidates = useMemo<LogoCandidateItem[]>(() => {
    if (!selectedRow) return [];
    const extra = scrapedLogosById[selectedRow.id] ?? [];
    const seen = new Set(selectedRow.logoCandidates.map((c) => c.url));
    return [
      ...selectedRow.logoCandidates,
      ...extra.filter((c) => !seen.has(c.url)),
    ];
  }, [selectedRow, scrapedLogosById]);

  const metrics = overview?.metrics;
  const readiness = overview?.readiness;
  const totalInst = metrics?.totalInstitutions || 0;
  const pct = (n: number) =>
    totalInst > 0 ? `${Math.round((n / totalInst) * 100)}%` : "0%";

  const selectedModelObj =
    RESEARCH_MODELS.find((m) => m.id === researchModel) ?? RESEARCH_MODELS[0];
  const isSelectedResearchProviderReady =
    selectedModelObj.provider === "gemini"
      ? Boolean(readiness?.geminiConfigured)
      : Boolean(readiness?.commandCodeConfigured);
  const researchProviderHint =
    selectedModelObj.provider === "gemini"
      ? readiness?.geminiConfigured
        ? "Maps Grounding"
        : "Missing GEMINI_API_KEY"
      : readiness?.commandCodeConfigured
      ? readiness?.searchProvider === "firecrawl"
        ? "1-req search: Firecrawl"
        : readiness?.searchProvider === "tavily"
        ? "1-req search: Tavily"
        : "Dossier only (no search key)"
      : "Missing COMMANDCODE_API_KEY";

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0B0F17] text-slate-100 overflow-hidden">
      {/* 4-Metric Coverage Header */}
      <div className="shrink-0 border-b border-slate-800 bg-[#0F1521]">
        {readiness && !readiness.neonConnected && (
          <div className="px-6 py-2 border-b border-slate-800/80 flex items-center justify-between gap-4 text-xs bg-amber-950/20">
            <span className="inline-flex items-center gap-2 text-amber-200 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              Local Dossier Preview — Sign in to Neon to sync, host logos, and lock columns
            </span>
            <button
              type="button"
              onClick={onGoToConnect}
              className="text-xs font-medium text-sky-400 hover:text-sky-300 cursor-pointer whitespace-nowrap"
            >
              Connect Neon
            </button>
          </div>
        )}

        {/* 4-Metric Tabular Coverage Strip (Explicit counts for each of the 3 target columns + Locks) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          <div className="px-6 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              1. Geo &amp; Maps URL (<span className="font-mono lowercase text-slate-300">geo</span>)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-xl font-semibold text-slate-100">
                {metrics?.geoCompleteCount ?? 0}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-400">
                / {totalInst} ({pct(metrics?.geoCompleteCount ?? 0)}) complete
              </span>
            </div>
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-400">
              {metrics?.geoPartialCount ?? 0} partial · {metrics?.mapsUrlCount ?? 0} maps_url · {metrics?.geoCoordsCount ?? 0} coords
            </div>
          </div>

          <div className="px-6 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              2. Location (<span className="font-mono lowercase text-slate-300">location</span>)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-xl font-semibold text-amber-300">
                {metrics?.locationCleanCount ?? 0}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-400">
                / {totalInst} ({pct(metrics?.locationCleanCount ?? 0)}) clean
              </span>
            </div>
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-400">
              {metrics?.locationFilledCount ?? 0} total filled ·{" "}
              {Math.max(0, totalInst - (metrics?.locationCleanCount ?? 0))} missing/dirty
            </div>
          </div>

          <div className="px-6 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              3. Logos (<span className="font-mono lowercase text-slate-300">logo_url</span>)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-xl font-semibold text-sky-400">
                {metrics?.logoPresentCount ?? 0}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-400">
                / {totalInst} ({pct(metrics?.logoPresentCount ?? 0)})
              </span>
            </div>
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-400">
              {metrics?.logosSelfHostedCount ?? 0} in bucket ·{" "}
              {Math.max(
                0,
                (metrics?.logoPresentCount ?? 0) -
                  (metrics?.logosSelfHostedCount ?? 0)
              )}{" "}
              external
            </div>
          </div>

          <div className="px-6 py-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              Verified &amp; Locked
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-xl font-semibold text-emerald-400">
                {metrics?.allThreeLockedCount ?? 0}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-400">
                / {totalInst} all 3 locked
              </span>
            </div>
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-400">
              geo:{metrics?.geoLockedCount ?? 0} · loc:{metrics?.locationLockedCount ?? 0} · logo:{metrics?.logoLockedCount ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* Segmented Cohort Bar */}
      <div className="shrink-0 px-6 border-b border-slate-800 bg-[#111827] flex items-center justify-between gap-4 overflow-x-auto">
        <div className="flex items-center gap-1">
          {COHORT_TABS.map((tab) => {
            const isActive = activeCohort === tab.id;
            const count = overview?.cohortCounts[tab.id] ?? 0;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveCohort(tab.id)}
                className={`relative px-3.5 py-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                  isActive
                    ? "text-sky-400"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <span className="font-mono text-[10px] text-slate-500">
                  {tab.step}
                </span>
                <span>{tab.label}</span>
                <span
                  className={`font-mono tabular-nums text-[11px] ${
                    isActive ? "text-sky-300" : "text-slate-500"
                  }`}
                >
                  {count}
                </span>
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-sky-400"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0 py-1.5">
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter institution, county, town..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            title="Refresh counts and rows"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[#161F30] border border-slate-700 text-slate-200 rounded hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Notification Banner */}
      {banner && (
        <div
          className={`shrink-0 px-6 py-2 border-b text-xs flex items-center justify-between gap-3 ${
            banner.kind === "error"
              ? "bg-rose-950/40 border-rose-900/70 text-rose-200"
              : banner.kind === "success"
              ? "bg-emerald-950/40 border-emerald-900/70 text-emerald-200"
              : "bg-sky-950/40 border-sky-900/70 text-sky-200"
          }`}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span>{banner.text}</span>
            {banner.action && (
              <button
                type="button"
                onClick={banner.action.onClick}
                className="font-semibold text-sky-300 hover:text-sky-200 underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                {banner.action.label}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Last Sync Receipt (shows exact institutions & columns written to Neon) */}
      {lastSyncReceipt && (
        <div className="shrink-0 bg-[#0D1320] border-b border-slate-800 px-6 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-slate-300">
              <span className="font-semibold text-emerald-400">
                Last Sync Receipt:
              </span>
              <span className="font-mono tabular-nums">
                {lastSyncReceipt.syncedCount} rows written ·{" "}
                {lastSyncReceipt.geoUpdatedCount} geo (maps_url + coords) ·{" "}
                {lastSyncReceipt.locationUpdatedCount} location
              </span>
              <button
                type="button"
                onClick={() =>
                  setLastSyncReceipt((prev) =>
                    prev ? { ...prev, expanded: !prev.expanded } : null
                  )
                }
                className="text-sky-400 hover:text-sky-300 underline underline-offset-2 cursor-pointer"
              >
                {lastSyncReceipt.expanded
                  ? "Hide synced rows"
                  : `Inspect ${lastSyncReceipt.items.length} synced row(s)`}
              </button>
              <button
                type="button"
                onClick={() => setActiveCohort("verify_lock")}
                className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2 cursor-pointer"
              >
                Open in Verify &amp; Lock →
              </button>
            </div>
            <button
              type="button"
              onClick={() => setLastSyncReceipt(null)}
              className="text-slate-500 hover:text-slate-300 cursor-pointer"
              aria-label="Dismiss sync receipt"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {lastSyncReceipt.expanded && (
            <div className="mt-2 max-h-48 overflow-y-auto border border-slate-800 rounded bg-[#0B0F17] divide-y divide-slate-800/70">
              {lastSyncReceipt.items.map((item) => (
                <div
                  key={item.institutionId}
                  className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-slate-200 truncate">
                      {item.institutionName}
                    </span>
                    <span className="font-mono text-emerald-400 shrink-0">
                      [{item.updatedColumns.join(", ")}]
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-slate-400 font-mono">
                    {item.lat != null && item.lng != null && (
                      <span>
                        {item.lat.toFixed(5)}, {item.lng.toFixed(5)}
                      </span>
                    )}
                    {item.mapsUrl && isSafeHttpUrl(item.mapsUrl) && (
                      <a
                        href={item.mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sky-400 hover:underline inline-flex items-center gap-1"
                      >
                        Maps <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {item.location && (
                      <span className="text-amber-300 font-sans truncate max-w-[240px]">
                        Loc: {item.location}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Cohort Action Toolbar */}
      <div className="shrink-0 px-6 py-2.5 border-b border-slate-800 bg-[#0F1521] flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono tabular-nums text-slate-400">
            {checkedIds.size} selected · {cohortRows.length} in cohort
          </span>

          {activeCohort === "staged_sync" && (
            <>
              <div className="inline-flex border border-slate-800 rounded bg-[#0B0F17] p-0.5 text-[11px]">
                {(
                  [
                    ["all", "All"],
                    ["pass", "Pass Only"],
                    ["flagged", "Flagged / Mismatch"],
                    [
                      "multi",
                      `Multiple Candidates (${metrics?.multipleCandidatesCount ?? 0})`,
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStagedFilter(key)}
                    className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap font-mono tabular-nums ${
                      stagedFilter === key
                        ? "bg-[#1E293B] text-slate-100 font-medium"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={syncIncludeLocation}
                  onChange={(e) => setSyncIncludeLocation(e.target.checked)}
                  className="accent-sky-500"
                />
                <span>Also backfill empty/dirty location</span>
              </label>
            </>
          )}

          {(activeCohort === "staged_sync" || activeCohort === "needs_research") && (
            <div className="flex items-center gap-2">
              <select
                value={researchModel}
                onChange={(e) => setResearchModel(e.target.value)}
                aria-label="Research model"
                className="px-2.5 py-1 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-sky-500"
              >
                {RESEARCH_MODELS.map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#111827]">
                    {m.label}
                  </option>
                ))}
              </select>
              <span
                className={`font-mono text-[11px] whitespace-nowrap ${
                  isSelectedResearchProviderReady ? "text-slate-400" : "text-amber-400"
                }`}
              >
                {researchProviderHint}
              </span>
            </div>
          )}

          {activeCohort === "verify_lock" && (
            <div className="flex items-center gap-3">
              {(["geo", "location", "logo_url"] as const).map((col) => (
                <label
                  key={col}
                  className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={verifyColumns[col]}
                    onChange={(e) =>
                      setVerifyColumns((prev) => ({
                        ...prev,
                        [col]: e.target.checked,
                      }))
                    }
                    className="accent-emerald-500"
                  />
                  <span>{col}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeCohort === "staged_sync" && (
            <>
              {batchResearchProgress ? (
                <button
                  type="button"
                  onClick={() => {
                    batchStopRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-rose-700 text-white rounded hover:bg-rose-600 cursor-pointer whitespace-nowrap"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Stop ({batchResearchProgress.current}/{batchResearchProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={checkedIds.size === 0 || !isSelectedResearchProviderReady}
                  title={
                    isSelectedResearchProviderReady
                      ? "Research missing or mismatched geo/location/logo fields for selected rows and save to staging"
                      : researchProviderHint
                  }
                  onClick={handleBatchResearch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#161F30] border border-sky-700/70 text-sky-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Research Selected ({Math.min(checkedIds.size, 20)})
                </button>
              )}
              <button
                type="button"
                disabled={isSyncingBatch || cohortRows.length === 0}
                onClick={() => {
                  const passing = cohortRows
                    .filter(
                      (r) =>
                        r.stagedCandidate?.validationStatus === "pass" &&
                        !r.hasMultipleCandidates
                    )
                    .slice(0, 50);
                  handleSyncStagedRows(passing);
                }}
                className="px-3 py-1.5 text-xs font-medium bg-[#161F30] border border-slate-700 text-slate-200 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Sync Top 50 Clean Passing
              </button>
              <button
                type="button"
                disabled={isSyncingBatch || checkedIds.size === 0}
                onClick={() =>
                  handleSyncStagedRows(
                    cohortRows.filter((r) => checkedIds.has(r.id))
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                {isSyncingBatch && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Sync Selected ({checkedIds.size})
              </button>
            </>
          )}

          {activeCohort === "needs_research" && (
            <>
              {batchResearchProgress ? (
                <button
                  type="button"
                  onClick={() => {
                    batchStopRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-rose-700 text-white rounded hover:bg-rose-600 cursor-pointer whitespace-nowrap"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Stop ({batchResearchProgress.current}/{batchResearchProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={checkedIds.size === 0 || !isSelectedResearchProviderReady}
                  title={
                    isSelectedResearchProviderReady
                      ? "Research missing/mismatched geo, location, or logo fields and save results to staging"
                      : researchProviderHint
                  }
                  onClick={handleBatchResearch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Run Research ({Math.min(checkedIds.size, 20)})
                </button>
              )}
            </>
          )}

          {activeCohort === "logos" && (
            <button
              type="button"
              disabled={
                checkedIds.size === 0 ||
                Boolean(batchLogoProgress) ||
                !readiness?.s3Configured
              }
              onClick={handleBatchHostLogos}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              {batchLogoProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Uploading {batchLogoProgress.current}/{batchLogoProgress.total}
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  Optimize &amp; Upload Selected ({Math.min(checkedIds.size, 25)})
                </>
              )}
            </button>
          )}

          {activeCohort === "verify_lock" && (
            <>
              <button
                type="button"
                disabled={checkedIds.size === 0 || isVerifyingLock}
                onClick={() =>
                  handleVerifyAndLock(Array.from(checkedIds), false)
                }
                className="px-3 py-1.5 text-xs font-medium bg-[#161F30] border border-slate-700 text-slate-200 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Verify Only
              </button>
              <button
                type="button"
                disabled={
                  checkedIds.size === 0 ||
                  isVerifyingLock ||
                  !readiness?.lockSchemaReady
                }
                onClick={() =>
                  handleVerifyAndLock(Array.from(checkedIds), true)
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-500 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                {isVerifyingLock ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Lock className="w-3.5 h-3.5" />
                )}
                Verify &amp; Lock Selected ({checkedIds.size})
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Split-Pane Workbench */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left/Center High-Density Data Grid */}
        <div className="flex-1 min-w-0 overflow-auto border-r border-slate-800">
          {loadError ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-xs text-rose-300">{loadError}</p>
              <button
                type="button"
                onClick={loadOverview}
                className="px-3 py-1.5 text-xs font-medium bg-[#161F30] border border-slate-700 rounded text-slate-200 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : loading && !overview ? (
            <div className="divide-y divide-slate-800/80">
              {Array.from({ length: 10 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-10 px-6 flex items-center gap-4 animate-pulse"
                >
                  <div className="w-3.5 h-3.5 bg-slate-800 rounded" />
                  <div className="w-56 h-3 bg-slate-800 rounded" />
                  <div className="w-24 h-3 bg-slate-800 rounded" />
                  <div className="w-32 h-3 bg-slate-800 rounded ml-auto" />
                </div>
              ))}
            </div>
          ) : cohortRows.length === 0 ? (
            <div className="h-full flex items-center justify-center p-8">
              <div className="max-w-md text-center space-y-3">
                <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  No Institutions Remaining in{" "}
                  {COHORT_TABS.find((t) => t.id === activeCohort)?.label}
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {searchQuery
                    ? "Try clearing your search filter to inspect other institutions."
                    : "All eligible records for this stage are either completed or already locked in PostgreSQL."}
                </p>
                {activeCohort === "staged_sync" && (
                  <button
                    type="button"
                    onClick={() => setActiveCohort("needs_research")}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 cursor-pointer"
                  >
                    Proceed to 02. Research Missing Geo
                  </button>
                )}
                {activeCohort === "needs_research" && (
                  <button
                    type="button"
                    onClick={() => setActiveCohort("logos")}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 cursor-pointer"
                  >
                    Proceed to 03. Logos &amp; Bucket
                  </button>
                )}
                {activeCohort === "logos" && (
                  <button
                    type="button"
                    onClick={() => setActiveCohort("verify_lock")}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-500 cursor-pointer"
                  >
                    Proceed to 04. Verify &amp; Lock
                  </button>
                )}
              </div>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-[#0F1521] border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input
                      type="checkbox"
                      aria-label="Select visible rows"
                      checked={
                        cohortRows.slice(0, 60).length > 0 &&
                        cohortRows
                          .slice(0, 60)
                          .every((r) => checkedIds.has(r.id))
                      }
                      onChange={toggleSelectAllVisible}
                      className="accent-sky-500 cursor-pointer"
                    />
                  </th>
                  <th className="px-3 py-2.5 font-medium">Institution</th>
                  <th className="px-3 py-2.5 font-medium">County</th>
                  <th className="px-3 py-2.5 font-medium">Geo / Maps</th>
                  <th className="px-3 py-2.5 font-medium">Location</th>
                  <th className="px-3 py-2.5 font-medium">Logo</th>
                  <th className="px-3 py-2.5 font-medium text-right">
                    Stage Signal
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {cohortRows.slice(0, 200).map((row) => {
                  const isSelected = selectedRow?.id === row.id;
                  const isChecked = checkedIds.has(row.id);
                  const isRowResearching = researchingIds.has(row.id);
                  const researched = researchById[row.id];
                  const rowCands = getRowGeoCandidates(row);
                  const activeCand = getRowActiveCandidate(row);
                  const rowHasMulti = getRowHasMultipleCandidates(row);
                  const valStatus =
                    activeCand?.validationStatus ??
                    researched?.validationStatus ??
                    row.stagedCandidate?.validationStatus ??
                    "missing";

                  return (
                    <tr
                      key={row.id}
                      onClick={() => setSelectedRowId(row.id)}
                      className={`h-10 transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-[#161F30]"
                          : "hover:bg-white/[0.025]"
                      }`}
                    >
                      <td
                        className="px-4 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheck(row.id)}
                          className="accent-sky-500 cursor-pointer"
                        />
                      </td>

                      <td className="px-3 max-w-[260px]">
                        <div className="font-medium text-slate-100 truncate">
                          {row.name}
                        </div>
                      </td>

                      <td className="px-3 text-slate-400 whitespace-nowrap">
                        {row.county || "—"}
                      </td>

                      {/* Geo cell */}
                      <td className="px-3 whitespace-nowrap font-mono text-[11px]">
                        {row.geoLocked ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <Lock className="w-3 h-3" />
                            Locked
                          </span>
                        ) : row.isGeoComplete ? (
                          <span
                            className="inline-flex items-center gap-1.5 text-emerald-300"
                            title="Complete: valid maps_url + Kenya lat/lng coordinates (ready for Schologic map)"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Complete
                          </span>
                        ) : row.geoCompleteness === "partial_no_coords" ? (
                          <span
                            className="inline-flex items-center gap-1.5 text-amber-400"
                            title="Partial: has maps_url but missing lat/lng coordinates (cannot render pin on map)"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                            No Coords
                          </span>
                        ) : row.geoCompleteness === "partial_no_maps_url" ? (
                          <span
                            className="inline-flex items-center gap-1.5 text-amber-400"
                            title="Partial: has lat/lng coordinates but missing maps_url"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                            No Maps URL
                          </span>
                        ) : row.stagedCandidate ? (
                          <span className="inline-flex items-center gap-1.5 text-sky-400">
                            <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                            {row.stagedCandidate.source === "both"
                              ? "Staged+Dos"
                              : row.stagedCandidate.source === "neon_staging"
                              ? "Staging"
                              : "Dossier"}
                          </span>
                        ) : (
                          <span className="text-slate-500">Missing</span>
                        )}
                      </td>

                      {/* Location cell */}
                      <td className="px-3 max-w-[180px] truncate text-[11px]">
                        {row.locationLocked ? (
                          <span className="inline-flex items-center gap-1 font-mono text-emerald-400">
                            <Lock className="w-3 h-3 shrink-0" />
                            <span className="truncate">{row.location || "Locked"}</span>
                          </span>
                        ) : row.hasCleanLocation ? (
                          <span className="text-slate-300" title={row.location}>
                            {row.location}
                          </span>
                        ) : (
                          <span className="text-amber-400/90 font-mono">
                            {row.location ? "Dirty" : "Empty"}
                          </span>
                        )}
                      </td>

                      {/* Logo cell */}
                      <td className="px-3 whitespace-nowrap font-mono text-[11px]">
                        {row.logoLocked ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <Lock className="w-3 h-3" />
                            Locked
                          </span>
                        ) : row.isLogoSelfHosted ? (
                          <span className="text-emerald-400">Self-Hosted</span>
                        ) : row.logoCandidates.some((c) => !c.rejectedReason) ? (
                          <span className="text-sky-400">
                            {row.logoCandidates.filter((c) => !c.rejectedReason).length}{" "}
                            cand.
                          </span>
                        ) : (
                          <span className="text-slate-500">None</span>
                        )}
                      </td>

                      {/* Stage Signal (right-aligned tabular) */}
                      <td className="px-3 text-right whitespace-nowrap font-mono tabular-nums text-[11px]">
                        {isRowResearching ? (
                          <span className="inline-flex items-center gap-1 text-sky-400">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Researching
                          </span>
                        ) : activeCohort === "staged_sync" ||
                          activeCohort === "needs_research" ? (
                          rowHasMulti ? (
                            <span className="text-amber-400">
                              MULTI CAND ({rowCands.length})
                            </span>
                          ) : valStatus === "pass" ? (
                            <span className="text-emerald-400">PASS</span>
                          ) : valStatus === "county_mismatch" ? (
                            <span className="text-rose-400">COUNTY MISMATCH</span>
                          ) : valStatus === "town_only" ? (
                            <span className="text-amber-400">TOWN ONLY</span>
                          ) : (
                            <span className="text-slate-500">NEEDS PIN</span>
                          )
                        ) : activeCohort === "logos" ? (
                          logoPreviewById[row.id] ? (
                            <span className="text-emerald-400">
                              {logoPreviewById[row.id].format.toUpperCase()}{" "}
                              {formatBytes(logoPreviewById[row.id].optimizedBytes)}
                            </span>
                          ) : (
                            <span className="text-slate-400">
                              {row.logo_url ? "External URL" : "Discover"}
                            </span>
                          )
                        ) : activeCohort === "verify_lock" ? (
                          verifyChecksById[row.id] ? (
                            <span className="text-emerald-400">
                              {
                                verifyChecksById[row.id].filter((c) => c.passed)
                                  .length
                              }
                              /{verifyChecksById[row.id].length} pass
                            </span>
                          ) : (
                            <span className="text-slate-400">Ready</span>
                          )
                        ) : (
                          <span className="text-emerald-400">
                            {row.locked_fields.length} locked
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Right Evidence & Action Inspector Drawer */}
        <aside className="w-[430px] shrink-0 bg-[#0F1521] overflow-y-auto p-5 space-y-5">
          {!selectedRow ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-500">
              Select an institution row to inspect geo, logos, and locks.
            </div>
          ) : (
            <>
              {/* Header */}
              <div className="space-y-1.5 pb-4 border-b border-slate-800">
                <h2 className="font-display text-sm font-semibold text-slate-100 leading-snug">
                  {selectedRow.name}
                </h2>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                  <span>
                    {selectedRow.town ? `${selectedRow.town}, ` : ""}
                    {selectedRow.county || "Unknown county"}
                  </span>
                  {isSafeHttpUrl(selectedRow.website) && (
                    <a
                      href={selectedRow.website}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sky-400 hover:underline truncate max-w-[200px]"
                    >
                      Website
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  )}
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  {selectedRow.id}
                </div>
              </div>

              {/* Per-Column Lock Matrix (Always visible with Unlock Escape Hatch) */}
              <section className="space-y-2 pb-4 border-b border-slate-800">
                <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
                  Column Lock State
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  {(
                    [
                      { key: "geo", label: "geo", locked: selectedRow.geoLocked },
                      {
                        key: "location",
                        label: "location",
                        locked: selectedRow.locationLocked,
                      },
                      {
                        key: "logo_url",
                        label: "logo_url",
                        locked: selectedRow.logoLocked,
                      },
                    ] as const
                  ).map((c) => (
                    <div
                      key={c.key}
                      className="p-2 rounded bg-[#0B0F17] border border-slate-800 flex items-center justify-between gap-1"
                    >
                      <span className="font-mono text-[11px] text-slate-300">
                        {c.label}
                      </span>
                      {c.locked ? (
                        <button
                          type="button"
                          onClick={() =>
                            setUnlockTargetCol(
                              unlockTargetCol === c.key ? null : c.key
                            )
                          }
                          title={`Click to unlock ${c.label}`}
                          className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-400 hover:text-amber-300 cursor-pointer"
                        >
                          <Lock className="w-3 h-3" />
                        </button>
                      ) : (
                        <span className="text-[10px] font-mono text-slate-500">
                          open
                        </span>
                      )}
                    </div>
                  ))}
                </div>

                {unlockTargetCol && (
                  <div className="p-3 rounded bg-[#0B0F17] border border-amber-900/70 space-y-2 text-xs">
                    <div className="flex items-center justify-between text-amber-300 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <Unlock className="w-3.5 h-3.5" />
                        Unlock "{unlockTargetCol}"?
                      </span>
                      <button
                        type="button"
                        onClick={() => setUnlockTargetCol(null)}
                        className="text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={unlockReason}
                      onChange={(e) => setUnlockReason(e.target.value)}
                      placeholder="Audit reason (e.g., campus relocated, logo rebrand)"
                      className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="button"
                      disabled={isUnlocking}
                      onClick={() =>
                        handleUnlockColumn(selectedRow, unlockTargetCol)
                      }
                      className="px-3 py-1 text-xs font-semibold bg-amber-600 text-white rounded hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
                    >
                      {isUnlocking ? "Unlocking..." : "Confirm Unlock"}
                    </button>
                  </div>
                )}
              </section>

              {/* PHASE 1 & 2 INSPECTOR: Staged Sync, Multi-Candidate Picker & Targeted Research */}
              {(activeCohort === "staged_sync" ||
                activeCohort === "needs_research") && (() => {
                const freshRes = researchById[selectedRow.id];
                const rowCands = getRowGeoCandidates(selectedRow);
                const activeCand = getRowActiveCandidate(selectedRow);
                const rowHasMulti = getRowHasMultipleCandidates(selectedRow);
                const groundingLinks =
                  freshRes?.groundingLinks?.length
                    ? freshRes.groundingLinks
                    : selectedRow.stagedGroundingLinks ?? [];
                const activeValStatus =
                  activeCand?.validationStatus ??
                  freshRes?.validationStatus ??
                  selectedRow.stagedCandidate?.validationStatus ??
                  null;
                const activeValNotes =
                  activeCand?.validationNotes ??
                  freshRes?.validationNotes ??
                  selectedRow.stagedCandidate?.validationNotes ??
                  [];
                const activeDistanceKm =
                  activeCand?.distanceFromCountyKm ??
                  selectedRow.stagedCandidate?.distanceFromCountyKm ??
                  null;
                const lastModel =
                  freshRes?.modelUsed ?? selectedRow.stagedResearchMeta?.modelUsed;
                const lastSearch =
                  freshRes?.searchProviderUsed ??
                  selectedRow.stagedResearchMeta?.searchProviderUsed;
                const lastTargeted =
                  freshRes?.targetedFields ??
                  selectedRow.stagedResearchMeta?.targetedFields;

                return (
                <section className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-medium flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-sky-400" />
                      {activeCohort === "staged_sync"
                        ? "Staged / Researched Candidate"
                        : "Targeted Gap Research"}
                    </span>

                    <button
                      type="button"
                      disabled={
                        researchingIds.has(selectedRow.id) ||
                        !isSelectedResearchProviderReady
                      }
                      title={
                        isSelectedResearchProviderReady
                          ? `Research only missing/mismatched fields using ${selectedModelObj.label}`
                          : researchProviderHint
                      }
                      onClick={() =>
                        handleSingleResearch(selectedRow, researchHint)
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold bg-sky-600 text-white rounded hover:bg-sky-500 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      {researchingIds.has(selectedRow.id) ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      {activeCohort === "staged_sync"
                        ? "Re-Research Mismatch"
                        : "Run Targeted Research"}
                    </button>
                  </div>

                  {/* Unboxed Column-Scope & Last Run Metadata */}
                  <div className="text-[11px] text-slate-400 space-y-1">
                    <div>
                      <span className="text-slate-500">Research scope: </span>
                      {selectedRow.researchTargets.length > 0 ? (
                        <span className="font-mono text-sky-300">
                          {selectedRow.researchTargetReasons.join(" · ")}
                        </span>
                      ) : (
                        <span className="font-mono text-emerald-400">
                          all unlocked fields complete/clean
                        </span>
                      )}
                    </div>
                    {lastModel && (
                      <div className="font-mono text-[10px] text-slate-500">
                        Last run: {lastModel}
                        {lastSearch ? ` · ${lastSearch}` : ""}
                        {lastTargeted && lastTargeted.length > 0
                          ? ` · targeted [${lastTargeted.join(", ")}]`
                          : ""}
                      </div>
                    )}
                  </div>

                  {/* Optional hint for targeted research */}
                  <input
                    type="text"
                    value={researchHint}
                    onChange={(e) => setResearchHint(e.target.value)}
                    placeholder="Optional hint (road name, landmark, alternate campus name)..."
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  />

                  {/* Multi-Candidate Manual Selection Panel */}
                  {rowCands.length > 1 && (
                    <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="uppercase tracking-wider font-medium text-slate-300">
                          Candidate Selection ({rowCands.length})
                        </span>
                        <span
                          className={`font-mono font-semibold ${
                            rowHasMulti
                              ? "text-amber-400"
                              : selectedRow.candidateResolution === "resolved_manual"
                              ? "text-emerald-400"
                              : "text-sky-400"
                          }`}
                        >
                          {rowHasMulti
                            ? "SELECT MANUALLY"
                            : selectedRow.candidateResolution === "resolved_manual"
                            ? "MANUAL CHOICE SAVED"
                            : "AUTO-RANKED"}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {rowCands.map((cand) => {
                          const isPicked = activeCand?.id === cand.id;
                          const candLat = cand.geo.lat ?? cand.geo.latitude;
                          const candLng = cand.geo.lng ?? cand.geo.longitude;
                          return (
                            <label
                              key={cand.id}
                              onClick={() =>
                                setActiveCandidateIdByRow((prev) => ({
                                  ...prev,
                                  [selectedRow.id]: cand.id,
                                }))
                              }
                              className={`block p-2.5 rounded border cursor-pointer transition-colors ${
                                isPicked
                                  ? "border-sky-500 bg-[#161F30]"
                                  : "border-slate-800 bg-[#0F1521] hover:border-slate-700"
                              }`}
                            >
                              <div className="flex items-start gap-2">
                                <input
                                  type="radio"
                                  name={`cand-${selectedRow.id}`}
                                  checked={isPicked}
                                  onChange={() =>
                                    setActiveCandidateIdByRow((prev) => ({
                                      ...prev,
                                      [selectedRow.id]: cand.id,
                                    }))
                                  }
                                  className="mt-0.5 accent-sky-500 shrink-0"
                                />
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="font-medium text-slate-100 truncate">
                                      {cand.label}
                                    </span>
                                    <span
                                      className={`font-mono shrink-0 ${
                                        cand.validationStatus === "pass"
                                          ? "text-emerald-400"
                                          : cand.validationStatus === "county_mismatch"
                                          ? "text-rose-400"
                                          : "text-amber-400"
                                      }`}
                                    >
                                      {cand.validationStatus.toUpperCase()}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-[10px] text-slate-400">
                                    {candLat != null && candLng != null && (
                                      <span>
                                        {Number(candLat).toFixed(5)}, {Number(candLng).toFixed(5)}
                                      </span>
                                    )}
                                    {cand.distanceFromCountyKm != null && (
                                      <span>· {cand.distanceFromCountyKm} km</span>
                                    )}
                                    {isSafeHttpUrl(cand.geo.maps_url) && (
                                      <a
                                        href={cand.geo.maps_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-0.5 text-sky-400 hover:underline"
                                      >
                                        · Maps
                                        <ExternalLink className="w-2.5 h-2.5" />
                                      </a>
                                    )}
                                  </div>
                                  {cand.geo.formatted_address && (
                                    <div className="text-[11px] text-slate-300 truncate">
                                      {cand.geo.formatted_address}
                                    </div>
                                  )}
                                  {(cand.notes || cand.validationNotes[0]) && (
                                    <div className="text-[10px] text-slate-400 leading-snug">
                                      {cand.notes || cand.validationNotes[0]}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>

                      {activeCand && (
                        <button
                          type="button"
                          disabled={
                            isSavingCandidateSelection || !readiness?.neonConnected
                          }
                          onClick={() =>
                            handleSaveCandidateSelectionToStaging(
                              selectedRow,
                              activeCand
                            )
                          }
                          className="w-full py-1.5 text-xs font-medium bg-[#161F30] border border-sky-700/70 text-sky-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          {isSavingCandidateSelection && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          Save Selected Candidate to Staging
                        </button>
                      )}
                    </div>
                  )}

                  {/* Discovered Logo Notice (when logo_url was targeted in research) */}
                  {(freshRes?.proposedLogoUrl || freshRes?.logoCandidateRejectedReason) && (
                    <div className="p-2.5 rounded bg-[#0B0F17] border border-slate-800 text-[11px] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sky-400">
                          {freshRes.proposedLogoUrl
                            ? "LOGO DISCOVERED (STAGED)"
                            : "LOGO CANDIDATE REJECTED"}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveCohort("logos")}
                          className="text-sky-300 hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Review in 03 Logos &amp; Bucket →
                        </button>
                      </div>
                      <div className="font-mono text-[10px] text-slate-400 truncate">
                        {freshRes.proposedLogoUrl || freshRes.logoCandidateRejectedReason}
                      </div>
                    </div>
                  )}

                  {/* Validation Notes */}
                  {activeValStatus && (
                    <div
                      className={`p-3 rounded border text-xs space-y-1.5 ${
                        activeValStatus === "pass"
                          ? "bg-emerald-950/20 border-emerald-900/60 text-emerald-200"
                          : "bg-amber-950/25 border-amber-900/60 text-amber-200"
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] font-semibold">
                        <span>
                          VALIDATION: {activeValStatus.toUpperCase()}
                        </span>
                        {activeDistanceKm != null && (
                          <span className="tabular-nums">
                            {activeDistanceKm} km from county center
                          </span>
                        )}
                      </div>
                      {activeValNotes.map((n, i) => (
                        <p key={i} className="text-[11px] opacity-90 leading-snug">
                          {n}
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Grounding & Search Links (Persisted in Staging or Fresh) */}
                  {groundingLinks.length > 0 && (
                    <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-1.5">
                      <div className="text-[11px] font-semibold text-sky-400 uppercase tracking-wider">
                        Maps &amp; Web Evidence Links
                      </div>
                      <ul className="space-y-1">
                        {groundingLinks
                          .filter((link) => isSafeHttpUrl(link.uri))
                          .map((link) => (
                            <li key={link.uri}>
                              <a
                                href={link.uri}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs text-sky-300 hover:text-sky-200 hover:underline break-all"
                              >
                                <ExternalLink className="w-3 h-3 shrink-0" />
                                <span>
                                  [{link.kind.toUpperCase()}] {link.title}
                                </span>
                              </a>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}

                  {/* Editable Geo & Location Fields */}
                  <div className="space-y-2.5 text-xs">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Google Maps URL (geo.maps_url)
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={draftMapsUrl}
                          disabled={selectedRow.geoLocked}
                          onChange={(e) => setDraftMapsUrl(e.target.value)}
                          placeholder="https://maps.google.com/..."
                          className="flex-1 px-2.5 py-1.5 font-mono text-[11px] bg-[#0B0F17] border border-slate-800 rounded text-slate-200 disabled:opacity-50 focus:outline-none focus:border-sky-500"
                        />
                        {isSafeHttpUrl(draftMapsUrl) && (
                          <a
                            href={draftMapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1.5 bg-[#161F30] border border-slate-700 rounded text-sky-400 hover:text-sky-300"
                            title="Open pin in Google Maps"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Latitude (geo.lat)
                        </label>
                        <input
                          type="text"
                          value={draftLat}
                          disabled={selectedRow.geoLocked}
                          onChange={(e) => setDraftLat(e.target.value)}
                          placeholder="-1.292100"
                          className="w-full px-2.5 py-1.5 font-mono tabular-nums text-[11px] bg-[#0B0F17] border border-slate-800 rounded text-slate-200 disabled:opacity-50 focus:outline-none focus:border-sky-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Longitude (geo.lng)
                        </label>
                        <input
                          type="text"
                          value={draftLng}
                          disabled={selectedRow.geoLocked}
                          onChange={(e) => setDraftLng(e.target.value)}
                          placeholder="36.821900"
                          className="w-full px-2.5 py-1.5 font-mono tabular-nums text-[11px] bg-[#0B0F17] border border-slate-800 rounded text-slate-200 disabled:opacity-50 focus:outline-none focus:border-sky-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Formatted Address (geo.formatted_address)
                      </label>
                      <input
                        type="text"
                        value={draftAddress}
                        disabled={selectedRow.geoLocked}
                        onChange={(e) => setDraftAddress(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded text-slate-200 disabled:opacity-50 focus:outline-none focus:border-sky-500"
                      />
                    </div>

                    <div className="pt-1 space-y-1.5">
                      <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draftApplyLocation}
                          disabled={selectedRow.locationLocked}
                          onChange={(e) =>
                            setDraftApplyLocation(e.target.checked)
                          }
                          className="accent-sky-500"
                        />
                        <span>
                          Update <span className="font-mono">location</span>{" "}
                          (canonical: "{selectedRow.location || "empty"}")
                        </span>
                      </label>
                      <input
                        type="text"
                        value={draftLocation}
                        disabled={!draftApplyLocation || selectedRow.locationLocked}
                        onChange={(e) => setDraftLocation(e.target.value)}
                        placeholder="Street / road / campus locality (never county name)"
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded text-slate-200 disabled:opacity-45 focus:outline-none focus:border-sky-500"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={
                        isApplyingGeo ||
                        !readiness?.neonConnected ||
                        (selectedRow.geoLocked && !draftApplyLocation)
                      }
                      onClick={handleApplyDraftGeo}
                      className="w-full py-2 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-500 disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      {isApplyingGeo && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      )}
                      Save Geo / Location to Neon
                    </button>
                  </div>
                </section>
                );
              })()}

              {/* PHASE 3 INSPECTOR: Logo Discovery, WebP/SVG Optimization & S3 Upload */}
              {activeCohort === "logos" && (
                <section className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-medium flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                      Logo Optimization (WebP ≤512px / SVG)
                    </span>
                    <button
                      type="button"
                      disabled={isDiscoveringLogos || !selectedRow.website}
                      onClick={() => handleDiscoverWebsiteLogos(selectedRow)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#161F30] border border-slate-700 text-slate-200 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                    >
                      {isDiscoveringLogos && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      Scan Official Site
                    </button>
                  </div>

                  {/* Discovered Candidates List */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400">
                      Candidates ({mergedLogoCandidates.length})
                    </div>
                    {mergedLogoCandidates.length === 0 ? (
                      <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 text-xs text-slate-500">
                        No staged or dossier logo candidates. Scan the official site, paste an image URL, or upload a local file below.
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-44 overflow-y-auto">
                        {mergedLogoCandidates.map((cand) => (
                          <div
                            key={cand.url}
                            className="p-2 rounded bg-[#0B0F17] border border-slate-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-[10px] text-slate-400">
                                {cand.source}
                                {cand.rejectedReason && (
                                  <span className="text-amber-400 ml-2">
                                    · {cand.rejectedReason}
                                  </span>
                                )}
                              </div>
                              <div
                                className="font-mono text-[11px] text-slate-200 truncate"
                                title={cand.url}
                              >
                                {cand.url}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isPreviewingLogo}
                              onClick={() => {
                                setCustomLogoUrl(cand.url);
                                setUploadedLogoDataUrl(null);
                                handlePreviewLogo(selectedRow.id, {
                                  sourceUrl: cand.url,
                                });
                              }}
                              className="px-2 py-1 text-[11px] font-medium bg-[#161F30] border border-slate-700 text-sky-300 rounded hover:bg-slate-800 shrink-0 cursor-pointer"
                            >
                              Preview
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Manual URL or Local Upload */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={customLogoUrl}
                        onChange={(e) => {
                          setCustomLogoUrl(e.target.value);
                          setUploadedLogoDataUrl(null);
                        }}
                        placeholder="Paste direct HTTPS logo URL..."
                        className="flex-1 px-2.5 py-1.5 font-mono text-[11px] bg-[#0B0F17] border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-sky-500"
                      />
                      <button
                        type="button"
                        disabled={!customLogoUrl.trim() || isPreviewingLogo}
                        onClick={() =>
                          handlePreviewLogo(selectedRow.id, {
                            sourceUrl: customLogoUrl.trim(),
                          })
                        }
                        className="px-2.5 py-1.5 text-[11px] font-medium bg-[#161F30] border border-slate-700 text-slate-200 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Optimize
                      </button>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      onChange={handleManualFileSelected}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full py-1.5 text-xs font-medium bg-[#0B0F17] border border-dashed border-slate-700 text-slate-300 rounded hover:border-sky-500 cursor-pointer"
                    >
                      Or Choose Local PNG / WebP / SVG File...
                    </button>
                  </div>

                  {/* Checkerboard Preview Card */}
                  {logoPreviewById[selectedRow.id] && (() => {
                    const prev = logoPreviewById[selectedRow.id];
                    const savingsPct =
                      prev.originalBytes > 0
                        ? Math.round(
                            ((prev.originalBytes - prev.optimizedBytes) /
                              prev.originalBytes) *
                              100
                          )
                        : 0;
                    return (
                      <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-3">
                        <div className="flex items-center justify-center p-4 rounded border border-slate-800 bg-[repeating-conic-gradient(#1e293b_0%_25%,#0f172a_0%_50%)] bg-[length:16px_16px]">
                          <img
                            src={prev.previewDataUrl}
                            alt={`${selectedRow.name} optimized logo preview`}
                            className="max-h-28 max-w-full object-contain"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px]">
                          <div>
                            <span className="text-slate-500">Format: </span>
                            <span className="text-emerald-400 uppercase font-semibold">
                              {prev.format}
                            </span>
                            {prev.width && prev.height && (
                              <span className="text-slate-400">
                                {" "}
                                ({prev.width}×{prev.height})
                              </span>
                            )}
                          </div>
                          <div className="text-right">
                            <span className="text-slate-400">
                              {formatBytes(prev.originalBytes)} →{" "}
                            </span>
                            <span className="text-sky-300 font-semibold">
                              {formatBytes(prev.optimizedBytes)}
                            </span>
                            {savingsPct > 0 && (
                              <span className="text-emerald-400">
                                {" "}
                                (-{savingsPct}%)
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="font-mono text-[10px] text-slate-400 break-all">
                          Target key: {prev.targetKey}
                        </div>

                        <button
                          type="button"
                          disabled={
                            isHostingLogo ||
                            selectedRow.logoLocked ||
                            !readiness?.s3Configured ||
                            !readiness?.neonConnected
                          }
                          onClick={() =>
                            handleHostLogo(
                              selectedRow,
                              uploadedLogoDataUrl
                                ? { uploadedDataUrl: uploadedLogoDataUrl }
                                : { sourceUrl: prev.sourceUrl }
                            )
                          }
                          className="w-full py-2 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-500 disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          {isHostingLogo ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          Upload to Bucket &amp; Save logo_url
                        </button>
                      </div>
                    );
                  })()}
                </section>
              )}

              {/* PHASE 4 & 5 INSPECTOR: Verify & Lock / Locked Archive */}
              {(activeCohort === "verify_lock" ||
                activeCohort === "locked_archive") && (
                <section className="space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-medium flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      Column Verification &amp; Audit
                    </span>
                    {activeCohort === "verify_lock" && (
                      <button
                        type="button"
                        disabled={
                          isVerifyingLock ||
                          !readiness?.neonConnected ||
                          !readiness?.lockSchemaReady
                        }
                        onClick={() =>
                          handleVerifyAndLock([selectedRow.id], true)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                      >
                        <Lock className="w-3 h-3" />
                        Verify &amp; Lock Row
                      </button>
                    )}
                  </div>

                  {/* Canonical Snapshot of the 3 target columns */}
                  <div className="space-y-2 text-xs">
                    <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-slate-300 font-semibold">geo</span>
                        <span
                          className={
                            selectedRow.geoLocked
                              ? "text-emerald-400"
                              : selectedRow.hasCanonicalGeo
                              ? "text-sky-400"
                              : "text-slate-500"
                          }
                        >
                          {selectedRow.geoLocked
                            ? "LOCKED"
                            : selectedRow.hasCanonicalGeo
                            ? "READY"
                            : "MISSING"}
                        </span>
                      </div>
                      {selectedRow.geo?.maps_url ? (
                        <a
                          href={String(selectedRow.geo.maps_url)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-400 hover:underline break-all"
                        >
                          {String(selectedRow.geo.maps_url)}
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <div className="text-slate-500 font-mono text-[11px]">
                          No maps_url
                        </div>
                      )}
                      {selectedRow.geo?.lat != null && (
                        <div className="font-mono tabular-nums text-[11px] text-slate-400">
                          {String(selectedRow.geo.lat)},{" "}
                          {String(selectedRow.geo.lng)}
                        </div>
                      )}
                    </div>

                    <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-slate-300 font-semibold">
                          location
                        </span>
                        <span
                          className={
                            selectedRow.locationLocked
                              ? "text-emerald-400"
                              : selectedRow.hasCleanLocation
                              ? "text-sky-400"
                              : "text-amber-400"
                          }
                        >
                          {selectedRow.locationLocked
                            ? "LOCKED"
                            : selectedRow.hasCleanLocation
                            ? "CLEAN"
                            : "EMPTY / DIRTY"}
                        </span>
                      </div>
                      <div className="text-slate-200">
                        {selectedRow.location || "—"}
                      </div>
                    </div>

                    <div className="p-3 rounded bg-[#0B0F17] border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-slate-300 font-semibold">
                          logo_url
                        </span>
                        <span
                          className={
                            selectedRow.logoLocked
                              ? "text-emerald-400"
                              : selectedRow.isLogoSelfHosted
                              ? "text-sky-400"
                              : "text-amber-400"
                          }
                        >
                          {selectedRow.logoLocked
                            ? "LOCKED"
                            : selectedRow.isLogoSelfHosted
                            ? "SELF-HOSTED"
                            : selectedRow.logo_url
                            ? "EXTERNAL"
                            : "EMPTY"}
                        </span>
                      </div>
                      {selectedRow.logo_url ? (
                        <div className="flex items-center gap-3">
                          <img
                            src={selectedRow.logo_url}
                            alt=""
                            className="w-10 h-10 object-contain rounded border border-slate-800 bg-[#111827] p-1 shrink-0"
                          />
                          <a
                            href={selectedRow.logo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-[11px] text-sky-400 hover:underline break-all"
                          >
                            {selectedRow.logo_url}
                          </a>
                        </div>
                      ) : (
                        <div className="text-slate-500 font-mono text-[11px]">
                          No logo_url
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Live Check Verdicts if run in this session */}
                  {verifyChecksById[selectedRow.id] && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-800">
                      <div className="text-[11px] font-semibold text-slate-300">
                        Latest Verification Results
                      </div>
                      {verifyChecksById[selectedRow.id].map((chk) => (
                        <div
                          key={chk.column}
                          className="p-2.5 rounded bg-[#0B0F17] border border-slate-800 text-xs space-y-0.5"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="text-slate-200">{chk.column}</span>
                            <span
                              className={
                                chk.passed
                                  ? "text-emerald-400"
                                  : chk.status === "contradicted"
                                  ? "text-rose-400"
                                  : "text-amber-400"
                              }
                            >
                              {chk.alreadyLocked
                                ? "LOCKED (SKIPPED)"
                                : chk.passed
                                ? "CONFIRMED"
                                : chk.status.toUpperCase()}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 leading-snug">
                            {chk.rationale}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Audit Metadata from column_state_jsonb */}
                  {Object.keys(selectedRow.column_state_jsonb || {}).length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-800">
                      <div className="text-[11px] font-semibold text-slate-400">
                        Column Lock Audit Trail
                      </div>
                      {Object.entries(selectedRow.column_state_jsonb).map(
                        ([col, st]) => (
                          <div
                            key={col}
                            className="flex items-center justify-between text-[11px] font-mono text-slate-400"
                          >
                            <span className="text-slate-300">{col}</span>
                            <span>
                              {st.stage}
                              {st.locked_at
                                ? ` · ${new Date(st.locked_at).toLocaleDateString()}`
                                : ""}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
