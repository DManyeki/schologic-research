import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, "..");

const SAFE_ID_RE = /^[A-Za-z0-9._-]{2,120}$/;

const EXPECTED_CORPUS_FILES = [
  "register.jsonl",
  "records.jsonl",
  "docs.jsonl",
  "cue_universities.jsonl",
  "cue_programmes.jsonl",
  "kuccps_records.jsonl",
] as const;

export function getEvidenceRoot(): string {
  const configured = process.env.EVIDENCE_LOCAL_ROOT?.trim();
  if (configured) {
    return path.isAbsolute(configured)
      ? path.resolve(configured)
      : path.resolve(WORKSPACE_ROOT, configured);
  }
  return path.resolve(WORKSPACE_ROOT, "data", "evidence");
}

export function getCorpusDirectories(): string[] {
  const evidenceRoot = getEvidenceRoot();
  const candidates = [
    process.env.CORPUS_LOCAL_ROOT?.trim()
      ? path.resolve(WORKSPACE_ROOT, process.env.CORPUS_LOCAL_ROOT.trim())
      : "",
    path.join(evidenceRoot, "projects", "schologic-pipeline-national-corpus"),
    path.join(WORKSPACE_ROOT, "data", "corpus"),
    path.join(WORKSPACE_ROOT, "data", "projects", "schologic-pipeline-national-corpus"),
  ].filter(Boolean);
  return candidates.filter((dir) => fs.existsSync(dir));
}

export interface EvidenceInventory {
  evidenceRoot: string;
  dossiersCount: number;
  corpusDirectories: string[];
  corpusFiles: Array<{ name: string; bytes: number; path: string }>;
  corpusReady: boolean;
}

export function getEvidenceInventory(): EvidenceInventory {
  const evidenceRoot = getEvidenceRoot();
  const instDir = path.join(evidenceRoot, "institutions");
  let dossiersCount = 0;

  if (fs.existsSync(instDir)) {
    try {
      const entries = fs.readdirSync(instDir, { withFileTypes: true });
      dossiersCount = entries.filter((e) => e.isDirectory()).length;
    } catch {
      dossiersCount = 0;
    }
  }

  const corpusDirs = getCorpusDirectories();
  const foundMap = new Map<string, { name: string; bytes: number; path: string }>();

  for (const dir of corpusDirs) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (entry.name.endsWith(".jsonl") && !foundMap.has(entry.name)) {
          const full = path.join(dir, entry.name);
          const stat = fs.statSync(full);
          foundMap.set(entry.name, {
            name: entry.name,
            bytes: stat.size,
            path: path.relative(WORKSPACE_ROOT, full),
          });
        }
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  const corpusFiles = Array.from(foundMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const hasAnyExpected = EXPECTED_CORPUS_FILES.some((f) => foundMap.has(f));

  return {
    evidenceRoot: path.relative(WORKSPACE_ROOT, evidenceRoot) || "data/evidence",
    dossiersCount,
    corpusDirectories: corpusDirs.map((d) => path.relative(WORKSPACE_ROOT, d)),
    corpusFiles,
    corpusReady: hasAnyExpected || corpusFiles.length > 0,
  };
}

export function readInstitutionDossier(
  institutionId: string
): Record<string, unknown> | null {
  const cleanId = String(institutionId || "").trim();
  if (!SAFE_ID_RE.test(cleanId)) {
    return null;
  }

  const baseDir = path.resolve(getEvidenceRoot(), "institutions");
  const dossierPath = path.resolve(baseDir, cleanId, "dossier.json");

  if (!dossierPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(dossierPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(dossierPath, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readCachedEvidenceSnippet(
  institutionId: string,
  filename: string,
  maxChars = 6000
): { filename: string; content: string; truncated: boolean } | null {
  const cleanId = String(institutionId || "").trim();
  const cleanName = path.basename(String(filename || "").trim());
  if (!SAFE_ID_RE.test(cleanId) || !cleanName) {
    return null;
  }

  const instDir = path.resolve(getEvidenceRoot(), "institutions", cleanId);
  const baseDir = path.resolve(getEvidenceRoot(), "institutions");
  if (!instDir.startsWith(baseDir + path.sep)) {
    return null;
  }

  const filePath = path.resolve(instDir, cleanName);
  if (!filePath.startsWith(instDir + path.sep) || !fs.existsSync(filePath)) {
    return null;
  }

  try {
    const text = fs.readFileSync(filePath, "utf8");
    const truncated = text.length > maxChars;
    return {
      filename: cleanName,
      content: truncated ? text.slice(0, maxChars) : text,
      truncated,
    };
  } catch {
    return null;
  }
}
