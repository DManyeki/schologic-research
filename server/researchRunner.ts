import { GoogleGenAI } from "@google/genai";
import { readInstitutionDossier } from "./evidenceStore.ts";
import {
  normalizeCommandCodeModelId,
  resolveCommandCodeChatCompletionsUrl,
} from "./geoLogoPipeline.ts";
import {
  computeStagingDiffAndConflicts,
  flatten4RootToColumns,
  parseLockedFields,
  validate4RootPayload,
  type SyncDiffField,
} from "./pipelineEngine.ts";

export interface ResearchPreviewResult {
  institutionId: string;
  institutionName: string;
  modelUsed: string;
  providerUsed: "commandcode" | "gemini";
  dossierFound: boolean;
  payload4Root: Record<string, unknown>;
  ownershipByUrl: Record<string, string>;
  socialAttemptLog: unknown;
  flattenedColumns: Record<string, unknown>;
  sourcesByColumn: Record<string, string[]>;
  validation: ReturnType<typeof validate4RootPayload>;
  diffPreview: {
    fields: SyncDiffField[];
    conflictCount: number;
    autoApplyCount: number;
    unchangedCount: number;
  };
  externalSearchUsed: boolean;
  externalSearchHits: Array<{ title: string; url: string; snippet: string }>;
  rawNotes?: string;
}

function getCommandCodeApiKey(): string {
  for (const name of [
    "COMMANDCODE_API_KEY",
    "COMMAND_CODE_API_KEY",
    "COMMANDCODE_KEY",
    "commandcode_api_key",
  ]) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return "";
}

function getGeminiApiKey(): string {
  for (const name of [
    "gemini_api_key2",
    "GEMINI_API_KEY2",
    "GEMINI_API_KEY",
    "gemini_api_key",
  ]) {
    const val = process.env[name]?.trim();
    if (val && val !== "MY_GEMINI_API_KEY") return val;
  }
  return "";
}

async function runOptionalExternalSearch(
  query: string
): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey) {
    try {
      const resp = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyKey,
          query,
          max_results: 5,
          include_answer: false,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        return (data.results ?? [])
          .filter((r) => typeof r.url === "string")
          .map((r) => ({
            title: String(r.title ?? ""),
            url: String(r.url ?? ""),
            snippet: String(r.content ?? "").slice(0, 600),
          }));
      }
    } catch {
      // Fall through to Firecrawl if Tavily failed
    }
  }

  const fcKey = process.env.FIRECRAWL_API_KEY?.trim();
  if (fcKey) {
    try {
      const resp = await fetch("https://api.firecrawl.dev/v1/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fcKey}`,
        },
        body: JSON.stringify({ query, limit: 5 }),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          data?: Array<{ title?: string; url?: string; description?: string }>;
        };
        return (data.data ?? [])
          .filter((r) => typeof r.url === "string")
          .map((r) => ({
            title: String(r.title ?? ""),
            url: String(r.url ?? ""),
            snippet: String(r.description ?? "").slice(0, 600),
          }));
      }
    } catch {
      // Ignore search failure
    }
  }

  return [];
}

function buildCompactSnapshot(inst: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = {};
  const keep = [
    "id",
    "name",
    "type",
    "category",
    "ownership",
    "operational_status",
    "website",
    "email",
    "phone",
    "logo_url",
    "location",
    "town",
    "county",
    "region",
    "estimated_student_count",
    "has_elearning",
    "has_distance_learning",
    "has_teaching_courses",
    "campuses",
    "affiliation",
    "about",
    "description",
    "facilities",
    "accreditations",
    "research_origin",
    "research_status",
    "sync_status",
    "verification_status",
    "target_fields",
    "locked_fields",
    "conflict",
  ];
  for (const k of keep) {
    if (k in inst && inst[k] !== undefined) {
      compact[k] = inst[k];
    }
  }
  if (Array.isArray(inst.courses)) {
    compact.courses = (inst.courses as Array<Record<string, unknown>>)
      .slice(0, 35)
      .map((c) => `${c.name ?? ""}|${c.level ?? ""}|${c.exam_body ?? ""}`);
  }
  return compact;
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Research model did not return a valid JSON object.");
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
}

export async function runStage1Research(params: {
  institution: Record<string, unknown>;
  model?: string;
  useExternalSearch?: boolean;
  researcherHint?: string;
}): Promise<ResearchPreviewResult> {
  const inst = params.institution;
  const instId = String(inst.id ?? "").trim();
  const instName = String(inst.name ?? "").trim();
  if (!instId || !instName) {
    throw new Error("Institution id and name are required.");
  }

  const dossier = readInstitutionDossier(instId);
  const snapshot = buildCompactSnapshot(inst);

  let externalSearchHits: Array<{ title: string; url: string; snippet: string }> = [];
  if (params.useExternalSearch) {
    const q = `${instName} ${String(inst.county ?? "")} Kenya`.trim();
    externalSearchHits = await runOptionalExternalSearch(q);
  }

  const dossierBlock = dossier
    ? JSON.stringify(dossier, null, 2).slice(0, 18000)
    : "(no local dossier found on disk)";

  const systemPrompt = `You are the Schologic institutional research agent.
Produce a single JSON object with EXACTLY these top-level keys:
{
  "data": {
    "basic_info": {
      "website": string|null,
      "logo_url": string|null,
      "email": string|null,
      "phone": string|null,
      "location": { "location": string|null, "town": string|null, "county": string|null, "region": string|null },
      "sources": { "<field>": ["https://..."] }
    },
    "institution_profile": {
      "ownership": "public"|"private"|null,
      "type": "UNIVERSITY"|"TVET"|"KMTC"|null,
      "category": "NP"|"TVC"|"VTC"|null,
      "affiliation": string[]|null,
      "estimated_student_count": number|null,
      "has_teaching_courses": [boolean, ...string[]]|null,
      "has_distance_learning": ["verified"|"implied"|"none", string]|null,
      "has_elearning": ["verified"|"implied"|"none", string]|null,
      "campuses": string[]|null,
      "sources": { "<field>": ["https://..."] }
    },
    "context": {
      "about": string|null,
      "description": string|null,
      "facilities": string[]|null,
      "accreditations": string[]|null,
      "courses": [{"name": string, "level": string, "exam_body": string}],
      "sources": { "<field>": ["https://..."] }
    },
    "personal_contacts": [{"contact_name": string, "job_title": string, "email": string|null, "phone": string|null, "profile_summary": string|null, "source": string}]
  },
  "ownership_by_url": { "<url>": "self"|"regulator"|"third_party" },
  "social_attempt_log": { "queries": string[], "notes": string } | null
}

CRITICAL RULES:
- Never fabricate facts or URLs not present in the canonical snapshot, dossier, corpus, or external search snippets below.
- Never include forbidden keys: short_name, registration_number, registration_status, registration_date, licence_expiry, kuccps_id, kuccps_code, parent_ministry, departments, physical_address, three_operator_quorum, operators.
- Never put a root-level "sources" key inside "data" — sources go inside basic_info.sources, institution_profile.sources, context.sources.
- Phones must normalize to +254... and NEVER contain ****.
- location.location must NEVER be a Google Plus Code or bare county name.
- has_elearning & has_distance_learning MUST be ["verified"|"implied"|"none", "<reasoning>"].
- For courses: map Craft->Certificate, Level 3->Artisan, Level 4->Certificate, Level 5->Diploma, Level 6->Higher Diploma. University senate exams -> "internal". Never drop stored courses.`;

  const lockedFields = parseLockedFields(inst);
  const lockedInstruction =
    lockedFields.length > 0
      ? `\n- LOCKED COLUMNS (DO NOT MODIFY): [${lockedFields.join(", ")}]. Copy existing canonical values or leave null; locked columns are protected from re-research.`
      : "";

  const userPrompt = `INSTITUTION SNAPSHOT:
${JSON.stringify(snapshot, null, 2)}${lockedInstruction}

PRE-FETCHED DOSSIER (data/evidence/institutions/${instId}/dossier.json):
${dossierBlock}
${
  externalSearchHits.length > 0
    ? `\nEXTERNAL SEARCH HITS:\n${JSON.stringify(externalSearchHits, null, 2)}`
    : ""
}
${
  params.researcherHint?.trim()
    ? `\nHUMAN RESEARCHER INSTRUCTION:\n${params.researcherHint.trim()}`
    : ""
}

Return valid JSON only.`;

  const chosenModel = (params.model || "stealth/glyph-cluster:free").trim();
  const useGemini = chosenModel.startsWith("gemini-");

  let rawResponseText = "";
  let providerUsed: "commandcode" | "gemini" = "commandcode";

  if (useGemini) {
    const geminiKey = getGeminiApiKey();
    if (!geminiKey) {
      throw new Error("GEMINI_API_KEY is not configured.");
    }
    providerUsed = "gemini";
    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const resp = await ai.models.generateContent({
      model: chosenModel,
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        responseMimeType: "application/json",
      },
    });
    rawResponseText = resp.text ?? "";
  } else {
    const ccKey = getCommandCodeApiKey();
    if (!ccKey) {
      throw new Error(
        "COMMANDCODE_API_KEY is not configured in Settings > Secrets."
      );
    }
    const endpointUrl = resolveCommandCodeChatCompletionsUrl(
      process.env.COMMANDCODE_BASE_URL
    );
    const normalizedModel = normalizeCommandCodeModelId(chosenModel);

    const resp = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ccKey}`,
      },
      body: JSON.stringify({
        model: normalizedModel,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(90000),
    });

    const textBody = await resp.text();
    if (!resp.ok) {
      throw new Error(
        `Command Code API HTTP ${resp.status} (${endpointUrl}): ${textBody.slice(0, 300)}`
      );
    }
    const parsed = JSON.parse(textBody) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    rawResponseText = parsed.choices?.[0]?.message?.content ?? "";
  }

  const parsedEnvelope = extractJsonObject(rawResponseText);
  const payload4Root = (
    parsedEnvelope.data && typeof parsedEnvelope.data === "object"
      ? parsedEnvelope.data
      : parsedEnvelope
  ) as Record<string, unknown>;
  const ownershipByUrl = (
    parsedEnvelope.ownership_by_url &&
    typeof parsedEnvelope.ownership_by_url === "object"
      ? parsedEnvelope.ownership_by_url
      : {}
  ) as Record<string, string>;
  const socialAttemptLog = parsedEnvelope.social_attempt_log ?? null;

  const validation = validate4RootPayload(payload4Root, {
    ownershipByUrl,
    socialAttemptLog,
  });

  const { columns: flattenedColumns, sourcesByColumn } =
    flatten4RootToColumns(payload4Root);

  for (const lf of lockedFields) {
    delete flattenedColumns[lf];
  }

  const diff = computeStagingDiffAndConflicts(inst, flattenedColumns);

  return {
    institutionId: instId,
    institutionName: instName,
    modelUsed: chosenModel,
    providerUsed,
    dossierFound: Boolean(dossier),
    payload4Root,
    ownershipByUrl,
    socialAttemptLog,
    flattenedColumns,
    sourcesByColumn,
    validation,
    diffPreview: {
      fields: diff.fields,
      conflictCount: diff.conflictCount,
      autoApplyCount: diff.autoApplyCount,
      unchangedCount: diff.unchangedCount,
    },
    externalSearchUsed: params.useExternalSearch === true,
    externalSearchHits,
    rawNotes: rawResponseText.slice(0, 500),
  };
}
