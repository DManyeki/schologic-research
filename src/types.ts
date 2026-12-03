export type FieldRole =
  | 'identifier'
  | 'url'
  | 'location'
  | 'accreditation'
  | 'prior_status'
  | 'prior_note'
  | 'flagged_fields'
  | 'attribute'
  | 'ignore';

export interface FieldMapping {
  key: string;
  role: FieldRole;
  verifyEnabled: boolean;
  promptHint: string;
}

export type FilterOperator =
  | 'equals'
  | 'contains'
  | 'not_equals'
  | 'is_empty'
  | 'is_not_empty';

export interface ColumnFilterRule {
  id: string;
  column: string;
  operator: FilterOperator;
  value: string;
  enabled: boolean;
}

export interface UnresolvedRuleConfig {
  matchLogic: 'AND' | 'OR';
  columnFilters: ColumnFilterRule[];
  noteField: string;
  flaggedField: string;
  treatEmptyAsUnresolved: boolean;
}

export interface GroundSource {
  title: string;
  uri: string;
  sourceType: 'official_site' | 'registry' | 'web_search';
}

export type FieldVerificationStatus =
  | 'match'
  | 'discrepancy'
  | 'resolved_missing'
  | 'still_unverified';

export type FieldDecision =
  | 'pending'
  | 'accepted'
  | 'kept_original'
  | 'edited';

export interface PriorFieldVerdict {
  status: string;
  rationale: string;
  sourceUrl?: string;
  urlChecked?: string;
}

export interface FieldVerificationResult {
  fieldKey: string;
  originalValue: string;
  priorFlagged: boolean;
  verifiedValue: string;
  status: FieldVerificationStatus;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
  evidenceSnippet: string;
  sourceUrls: string[];
  decision: FieldDecision;
  finalValue: string;
}

export interface SavedEvidenceEntry {
  fieldKey: string;
  previousValue: string;
  updatedValue: string;
  decision: FieldDecision;
  reasoning: string;
  evidenceSnippet: string;
  sourceUrls: string[];
}

export interface SavedVerificationRecord {
  savedAt: string;
  previousVerificationStatus: string;
  newVerificationStatus: string;
  entries: SavedEvidenceEntry[];
  allSourceUrls: string[];
}

export type TriageState =
  | 'unresolved'
  | 'investigating'
  | 'needs_review'
  | 'resolved'
  | 'previously_clean'
  | 'api_error';

export interface InstitutionRecord {
  id: string;
  neonId?: string;
  rowIndex: number;
  initialRaw: Record<string, unknown>;
  raw: Record<string, unknown>;
  stagingRaw?: Record<string, unknown> | null;
  displayName: string;
  websiteUrl: string;
  locationLabel: string;
  priorStatus: string;
  priorNote: string;
  flaggedFields: string[];
  manualFlaggedFields: string[];
  lockedFields: string[];
  columnState: Record<string, ColumnStateEntry>;
  priorFieldVerdicts: Record<string, PriorFieldVerdict>;
  triageState: TriageState;
  researcherHint: string;
  lastVerifiedAt?: string;
  summaryNote?: string;
  discoveredOfficialUrl?: string;
  sources: GroundSource[];
  fieldResults: Record<string, FieldVerificationResult>;
  savedEvidence?: SavedVerificationRecord;
  errorMessage?: string;
}

export interface VerificationCapabilities {
  webSearch: boolean;
  officialSite: boolean;
  registryCheck: boolean;
}

export type GeminiModelId =
  | 'gemini-3.5-flash'
  | 'gemini-3.5-flash-lite'
  | 'gemini-4-hydrogen'
  | 'gemini-3.1-flash-lite'
  | 'gemini-4-neon'
  | 'gemini-4-carbon';

export type NeonQueueName =
  | 'research'
  | 're_research'
  | 'sync'
  | 'verification'
  | 'flagged'
  | 'conflict'
  | 'verified'
  | 'pending_review'
  | 'all';

export interface NeonStatusPayload {
  env: {
    neonUrlVar: string | null;
    neonAuthUrlVar: string | null;
    neonKeyVar: string | null;
    commandCodeKeyVar: string | null;
    firecrawlKeyVar: string | null;
    tavilyKeyVar: string | null;
    geminiKeyVar: string | null;
    s3Configured?: boolean;
    s3Bucket?: string | null;
    s3PublicBaseUrl?: string | null;
    detectedKeyNames: string[];
  };
  evidence: {
    evidenceRoot: string;
    dossiersCount: number;
    corpusDirectories: string[];
    corpusFiles: Array<{ name: string; bytes: number; path: string }>;
    corpusReady: boolean;
  };
  neon: {
    connected: boolean;
    host?: string;
    authMode: 'neon_auth_session' | 'static_jwt' | 'unauthenticated';
    counts: Record<string, number | null>;
    tablesAccessible: Record<string, boolean>;
    lockSchemaReady?: boolean;
    lockSchemaError?: string;
    error?: string;
  };
  session?: {
    authenticated: boolean;
    user?: { email: string; name?: string };
  };
}

export interface SyncDiffField {
  column: string;
  classification:
    | 'unchanged'
    | 'auto_fill'
    | 'auto_upgrade'
    | 'conflict'
    | 'canonical_kept'
    | 'locked';
  canonicalValue: unknown;
  stagedValue: unknown;
  recommendedValue: unknown;
  reason: string;
  existingConflictNote?: string;
}

export interface ResearchPreviewPayload {
  institutionId: string;
  institutionName: string;
  modelUsed: string;
  providerUsed: 'commandcode' | 'gemini';
  dossierFound: boolean;
  payload4Root: Record<string, unknown>;
  ownershipByUrl: Record<string, string>;
  socialAttemptLog: unknown;
  flattenedColumns: Record<string, unknown>;
  sourcesByColumn: Record<string, string[]>;
  validation: {
    isValid: boolean;
    errors: string[];
    warnings: string[];
    operatorCount: number;
    operators: string[];
    quorumMet: boolean;
  };
  diffPreview: {
    fields: SyncDiffField[];
    conflictCount: number;
    autoApplyCount: number;
    unchangedCount: number;
  };
  externalSearchUsed: boolean;
  externalSearchHits: Array<{ title: string; url: string; snippet: string }>;
}

export interface DeterministicVerifyPayload {
  institutionId: string;
  dossierPresent: boolean;
  corpusLoaded: boolean;
  corpusMatchesCount: number;
  operatorCount: number;
  operators: string[];
  quorumOk: boolean;
  confirmedFields: string[];
  unverifiedFields: string[];
  contradictedFields: string[];
  fieldVerdicts: Record<
    string,
    {
      status: 'confirmed' | 'unverified' | 'contradicted';
      rationale: string;
      sourceUrl?: string;
    }
  >;
  recommendedVerificationStatus: 'verified' | 'flagged';
}

export interface VerifyInstitutionRequest {
  institutionName: string;
  websiteUrl: string;
  locationLabel: string;
  institutionContext?: Record<string, string>;
  priorStatus: string;
  priorNote: string;
  flaggedFields: string[];
  researcherHint: string;
  model?: GeminiModelId;
  targetFields: Array<{
    key: string;
    role: FieldRole;
    currentValue: string;
    promptHint: string;
    isFlagged: boolean;
    priorVerdictStatus?: string;
    priorVerdictRationale?: string;
  }>;
  capabilities: VerificationCapabilities;
}

export interface VerifyInstitutionResponse {
  discoveredOfficialUrl: string;
  executiveSummary: string;
  fields: Array<{
    fieldKey: string;
    verifiedValue: string;
    status: FieldVerificationStatus;
    confidence: 'high' | 'medium' | 'low';
    reasoning: string;
    evidenceSnippet: string;
    sourceUrls: string[];
  }>;
  sources: GroundSource[];
  verifiedAt: string;
  warnings?: string[];
}

export type DatasetFormat = 'csv' | 'json' | 'neon';

export interface DatasetMeta {
  fileName: string;
  format: DatasetFormat;
  columnOrder: string[];
  jsonRootKey: string | null;
  importedAt: string;
  neonQueue?: NeonQueueName;
}

export interface GeoObject {
  maps_url?: string | null;
  place_id?: string | null;
  plus_code?: string | null;
  lat?: number | null;
  lng?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  formatted_address?: string | null;
  business_status?: string | null;
  source_url?: string | null;
  observed_at?: string | null;
  lane?: string | null;
  [key: string]: unknown;
}

export type ColumnLifecycleStage =
  | 'pending'
  | 'staged_synced'
  | 'researched'
  | 'hosted'
  | 'verified'
  | 'locked';

export interface ColumnStateEntry {
  stage: ColumnLifecycleStage;
  source?: string;
  evidence_url?: string;
  original_url?: string;
  content_hash?: string;
  locked_at?: string;
  locked_by?: string;
  unlocked_at?: string;
  unlock_reason?: string;
  updated_at?: string;
}

export type GeoLogoCohort =
  | 'staged_sync'
  | 'needs_research'
  | 'logos'
  | 'verify_lock'
  | 'locked_archive';

export type GeoValidationStatus =
  | 'pass'
  | 'county_mismatch'
  | 'town_only'
  | 'invalid_coords'
  | 'missing';

export type GeoLogoTargetField = 'geo' | 'location' | 'logo_url';

export type GeoCandidateSource =
  | 'neon_staging'
  | 'local_dossier'
  | 'both'
  | 'research_primary'
  | 'research_alt'
  | 'canonical_upgrade';

export interface GeoCandidateOption {
  id: string;
  source: GeoCandidateSource;
  label: string;
  geo: GeoObject;
  proposedLocation: string | null;
  locationAction: 'keep_canonical' | 'backfill_empty' | 'replace_dirty' | 'none';
  validationStatus: GeoValidationStatus;
  validationNotes: string[];
  distanceFromCountyKm?: number | null;
  confidence?: 'high' | 'medium' | 'low';
  notes?: string;
}

export type CandidateResolutionStatus =
  | 'single_clear'
  | 'resolved_manual'
  | 'needs_selection'
  | 'none';

export interface GeoSyncCandidate {
  source: 'neon_staging' | 'local_dossier' | 'both';
  geo: GeoObject;
  proposedLocation: string | null;
  locationAction: 'keep_canonical' | 'backfill_empty' | 'replace_dirty' | 'none';
  validationStatus: GeoValidationStatus;
  validationNotes: string[];
  distanceFromCountyKm?: number | null;
  selectedCandidateId?: string;
}

export interface GeoGroundingLink {
  uri: string;
  title: string;
  kind: 'maps' | 'web';
}

export interface GeoResearchCandidate {
  institutionId: string;
  geo: GeoObject;
  geoCandidates: GeoCandidateOption[];
  selectedCandidateId: string | null;
  candidateResolution: CandidateResolutionStatus;
  proposedLocation: string | null;
  locationAction: 'keep_canonical' | 'backfill_empty' | 'replace_dirty' | 'none';
  proposedLogoUrl?: string | null;
  logoCandidateRejectedReason?: string | null;
  targetedFields: GeoLogoTargetField[];
  skippedCleanOrLockedFields: GeoLogoTargetField[];
  validationStatus: GeoValidationStatus;
  validationNotes: string[];
  groundingLinks: GeoGroundingLink[];
  rawSummary: string;
  modelUsed: string;
  providerUsed: 'commandcode' | 'gemini';
  searchProviderUsed?: 'firecrawl' | 'tavily' | 'google_maps' | 'google_search' | 'none';
  searchQueryUsed?: string | null;
  savedToStaging?: boolean;
  stagingSaveNote?: string;
  passUsed: 'commandcode_search' | 'commandcode_dossier' | 'google_maps' | 'google_search_fallback' | 'mixed';
}

export interface LogoCandidateItem {
  url: string;
  source: 'canonical' | 'neon_staging' | 'local_dossier' | 'website_scrape' | 'manual';
  rejectedReason?: string;
}

export interface LogoOptimizationPreview {
  institutionId: string;
  sourceUrl: string;
  format: 'webp' | 'svg';
  mimeType: string;
  originalBytes: number;
  optimizedBytes: number;
  width: number | null;
  height: number | null;
  hasAlpha: boolean;
  contentHash: string;
  targetKey: string;
  targetPublicUrl: string;
  previewDataUrl: string;
}

export interface ColumnVerifyCheck {
  column: 'geo' | 'location' | 'logo_url';
  passed: boolean;
  alreadyLocked: boolean;
  status: 'confirmed' | 'contradicted' | 'unverified';
  rationale: string;
  evidenceUrl?: string;
}

export interface GeoLogoRowItem {
  id: string;
  name: string;
  county: string;
  town: string;
  website: string;
  location: string;
  geo: GeoObject;
  logo_url: string;
  locked_fields: string[];
  column_state_jsonb: Record<string, ColumnStateEntry>;
  verified_fields_jsonb: Record<string, unknown>;
  hasCanonicalGeo: boolean;
  hasMapsUrl: boolean;
  hasGeoCoords: boolean;
  isGeoComplete: boolean;
  geoCompleteness: 'complete' | 'partial_no_coords' | 'partial_no_maps_url' | 'missing';
  hasCleanLocation: boolean;
  isLogoSelfHosted: boolean;
  geoLocked: boolean;
  locationLocked: boolean;
  logoLocked: boolean;
  stagedCandidate: GeoSyncCandidate | null;
  geoCandidates: GeoCandidateOption[];
  selectedCandidateId: string | null;
  candidateResolution: CandidateResolutionStatus;
  hasMultipleCandidates: boolean;
  researchTargets: GeoLogoTargetField[];
  researchTargetReasons: string[];
  stagedGroundingLinks?: GeoGroundingLink[];
  stagedResearchMeta?: {
    modelUsed?: string;
    providerUsed?: string;
    searchProviderUsed?: string;
    researchedAt?: string;
    targetedFields?: GeoLogoTargetField[];
    rawSummary?: string;
  } | null;
  logoCandidates: LogoCandidateItem[];
  cohorts: GeoLogoCohort[];
}

export interface GeoLogoOverviewPayload {
  readiness: {
    neonConnected: boolean;
    lockSchemaReady: boolean;
    lockSchemaError?: string;
    migrationSql: string;
    s3Configured: boolean;
    s3Bucket: string | null;
    s3PublicBaseUrl: string | null;
    s3MissingVars: string[];
    geminiConfigured: boolean;
    commandCodeConfigured: boolean;
    searchProvider: 'firecrawl' | 'tavily' | 'none';
  };
  metrics: {
    totalInstitutions: number;
    geoCompleteCount: number;
    geoPartialCount: number;
    geoSyncedCount: number;
    mapsUrlCount: number;
    geoCoordsCount: number;
    missingGeoCount: number;
    stagedReadyCount: number;
    multipleCandidatesCount: number;
    locationFilledCount: number;
    locationCleanCount: number;
    logoPresentCount: number;
    logosSelfHostedCount: number;
    geoLockedCount: number;
    locationLockedCount: number;
    logoLockedCount: number;
    allThreeLockedCount: number;
  };
  cohortCounts: Record<GeoLogoCohort, number>;
  rows: GeoLogoRowItem[];
  sourceMode: 'neon' | 'local_dossiers_only';
}



