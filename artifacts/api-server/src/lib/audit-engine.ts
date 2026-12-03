import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { db, auditsTable, stepsTable, checklistTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { CreateAuditBody } from "@workspace/api-zod";
import { getAudit, publish, type Finding } from "./audit-store";
import { parseManifest, riskyFileFindings, type ParsedManifest } from "./dependencies";
import { fetchGithub, scanOsv, parseGithubUrl, ExternalError } from "./external";
import { logger } from "./logger";

type Input = ReturnType<typeof CreateAuditBody.parse>;
const definitions = [
  ["Validate Input", "Page → Server"],
  ["Create Audit Run", "Server → Database"],
  ["Fetch Manifest & Diff", "Server → Outside Service"],
  ["Scan Vulnerabilities", "Server → Outside Service"],
  ["Score Blast Radius", "Server"],
  ["Save Report & Steps", "Server → Database"],
  ["Render & Enable Replay", "Server → Page"],
];

export function validateInput(input: Input) {
  if (input.source_type === "github") {
    if (!input.url?.trim()) throw new Error("Enter a GitHub repository or pull request URL.");
    parseGithubUrl(input.url.trim());
  } else {
    if (!input.manifest?.trim()) throw new Error("Paste a package.json or requirements.txt manifest.");
    parseManifest(input.manifest, input.manifest_type ?? "package.json");
  }
  if (input.token && /[\r\n]/.test(input.token)) throw new Error("Temporary token contains invalid characters.");
}

export async function startAudit(input: Input, owner: string) {
  const start = performance.now();
  validateInput(input);
  const validated = performance.now() - start;
  const id = randomUUID();
  const target = input.source_type === "github" ? input.url!.trim().replace("https://github.com/", "") : parseManifest(input.manifest!, input.manifest_type ?? "package.json").name;
  const creationStart = performance.now();
  await db.transaction(async (tx) => {
    await tx.insert(auditsTable).values({ id, owner_id: owner, source_type: input.source_type, target_name: target, failure_mode: input.failure_mode ?? "none" });
    await tx.insert(stepsTable).values(definitions.map(([name, layer], i) => ({
      id: randomUUID(), audit_id: id, step_number: i + 1, name: name!, layer: layer!,
      status: i === 0 ? "succeeded" : i === 1 ? "running" : "pending",
      duration_ms: i === 0 ? validated : 0,
      summary: i === 0 ? `Validated ${input.source_type === "github" ? "GitHub URL" : input.manifest_type ?? "package.json"} and scan options` : i === 1 ? "Creating persistent audit and seven run steps" : "Waiting for previous step",
      detail_json: i === 0 ? { input: { source_type: input.source_type, manifest_type: input.manifest_type, failure_mode: input.failure_mode ?? "none" }, output: { valid: true, token_policy: "Request-scoped memory only; not persisted or logged" } } : {},
    })));
  });
  await db.update(stepsTable).set({
    status: "succeeded", duration_ms: performance.now() - creationStart,
    summary: "Created audit and seven persistent run steps",
    detail_json: { input: { source_type: input.source_type }, output: { audit_id: id, stored_steps: 7 } },
  }).where(and(eq(stepsTable.audit_id, id), eq(stepsTable.step_number, 2)));
  const initial = await getAudit(id);
  // No request object or body is retained; only the single-run input enters the worker.
  const done = executeAudit(id, input, start);
  return { audit: initial!, done };
}

async function executeAudit(id: string, input: Input, start: number) {
  let currentStep = 3;
  let currentStart = performance.now();
  let recovered = false;
  const failure = input.failure_mode ?? "none";
  const allNotes: string[] = [];
  const findings: Finding[] = [];
  let parsed: ParsedManifest;
  let paths = (input.changed_files ?? "").split(/[\r\n,]+/).map((s) => s.trim().slice(0, 500)).filter(Boolean).slice(0, 300);
  const begin = async (step: number, summary: string) => {
    currentStep = step;
    currentStart = performance.now();
    await db.update(stepsTable).set({ status: "running", summary }).where(and(eq(stepsTable.audit_id, id), eq(stepsTable.step_number, step)));
    await publish(id);
  };
  const finish = async (summary: string, detail: Record<string, unknown>, status = "succeeded") => {
    await db.update(stepsTable).set({ status, duration_ms: performance.now() - currentStart, summary, detail_json: detail })
      .where(and(eq(stepsTable.audit_id, id), eq(stepsTable.step_number, currentStep)));
    await publish(id);
  };
  try {
    await begin(3, input.source_type === "github" ? "Fetching root manifest, supported lockfile and PR file paths" : "Parsing supplied manifest and changed-file paths");
    if (input.source_type === "github") {
      const result = await fetchGithub(input.url!.trim(), input.token, failure);
      parsed = result.parsed;
      paths = [...new Set([...paths, ...result.paths])].slice(0, 300);
      recovered ||= result.recovered;
      allNotes.push(...result.notes);
      await finish(`Loaded ${parsed.dependencies.length} dependencies and ${paths.length} changed paths${result.recovered ? " via raw fallback" : ""}`, {
        input: { url: input.url, simulated_failure: failure === "none" ? null : failure },
        output: { ...result.metadata, dependencies_loaded: parsed.dependencies.length, warnings: result.notes },
      }, result.recovered ? "recovered" : "succeeded");
    } else {
      parsed = parseManifest(input.manifest!, input.manifest_type ?? "package.json");
      await finish(`Parsed ${parsed.dependencies.length} dependencies and ${paths.length} supplied changed paths`, {
        input: { manifest_type: input.manifest_type ?? "package.json", changed_path_count: paths.length },
        output: { dependencies_loaded: parsed.dependencies.length, scope: "Direct manifest dependencies; no source code uploaded", changed_paths: paths },
      });
      if (failure === "github429" || failure === "private404") allNotes.push("GitHub failure simulation does not apply to pasted manifests. Use a GitHub URL to exercise that path.");
    }
    input.token = undefined;
    input.manifest = undefined;
    allNotes.push(...parsed.warnings);
    findings.push(...parsed.findings, ...riskyFileFindings(paths));
    await db.update(auditsTable).set({ package_count: parsed.dependencies.length }).where(eq(auditsTable.id, id));
    await begin(4, "Querying OSV for exact dependency versions");
    const scan = await scanOsv(parsed, failure === "osvTimeout");
    findings.push(...scan.findings);
    recovered ||= scan.recovered;
    allNotes.push(...scan.notes);
    await finish(scan.recovered ? `OSV unavailable; ${parsed.findings.length} static dependency checks retained` : `Scanned ${scan.queried} exact packages: ${scan.findings.length} vulnerability matches found`, {
      input: { ecosystem_counts: { npm: parsed.dependencies.filter((d) => d.ecosystem === "npm").length, PyPI: parsed.dependencies.filter((d) => d.ecosystem === "PyPI").length }, exact_versions: scan.exact_count, simulated_timeout: failure === "osvTimeout" },
      output: { queried: scan.queried, vulnerability_matches: scan.findings.length, warnings: scan.notes, service: "https://api.osv.dev/v1/querybatch" },
    }, scan.recovered ? "recovered" : "succeeded");
    for (const note of [...new Set(allNotes)]) findings.push({ id: randomUUID(), type: "coverage", severity: "info", title: "Audit coverage note", description: note });
    await begin(5, "Scoring vulnerability, dependency and changed-file risk");
    const weights: Record<string, number> = { critical: 30, high: 20, medium: 8, low: 3, unknown: 12, info: 0 };
    const rawScore = findings.filter((f) => f.type !== "coverage").reduce((total, f) => total + (weights[f.severity] ?? 0), 0);
    const coverageIncomplete = scan.recovered || scan.queried < parsed.dependencies.length || !parsed.dependencies.length || allNotes.some((n) => /limited|unavailable|not traversed|omitted|could not/.test(n));
    const score = Math.min(100, Math.max(coverageIncomplete ? 15 : 0, rawScore));
    const coverage = `${scan.queried}/${parsed.dependencies.length} direct dependency versions checked against OSV. ${coverageIncomplete ? "Partial coverage — do not interpret as a clean bill of health." : "Exact direct dependency coverage; not a source-code or full transitive audit."}`;
    await finish(`Blast score ${score}/100 from ${findings.filter((f) => f.type !== "coverage").length} risk findings`, {
      input: { severity_weights: weights, risk_findings: findings.filter((f) => f.type !== "coverage").length },
      output: { blast_score: score, raw_score: rawScore, partial_coverage_floor: 15, coverage, rule: "min(100, max(partial coverage ? 15 : 0, sum(severity weights)))", disclaimer: "Review aid, not exploitability assessment or security certification" },
    });
    await begin(6, "Saving findings and merge-readiness checklist");
    const checklist = findings.map((f) => ({
      id: randomUUID(), audit_id: id, severity: f.severity,
      title: f.type === "coverage" ? `Acknowledge coverage: ${f.description}` : f.title,
      is_completed: false,
    }));
    if (!checklist.length) checklist.push({ id: randomUUID(), audit_id: id, severity: "info", title: "Review audit scope and confirm source changes were inspected separately", is_completed: false });
    await db.transaction(async (tx) => {
      await tx.update(auditsTable).set({ blast_score: score, findings_json: findings, coverage }).where(eq(auditsTable.id, id));
      await tx.insert(checklistTable).values(checklist);
    });
    await finish(`Saved ${findings.length} findings and ${checklist.length} checklist actions`, {
      input: { findings: findings.length, checklist_actions: checklist.length },
      output: { persistent: true, checklist_policy: "Checking acknowledges review; does not remediate a vulnerability", steps_saved: 7 },
    });
    await begin(7, "Preparing saved report for browser rendering and replay");
    const report = await getAudit(id);
    JSON.stringify(report);
    await finish("Report serialized; saved timings and checklist ready for browser replay", {
      input: { audit_id: id },
      output: { report_available: true, replay_steps: 7, note: "Server measures report preparation and stream dispatch readiness, not browser paint time" },
    });
    await db.update(auditsTable).set({
      status: recovered ? "recovered" : "succeeded", total_duration_ms: performance.now() - start,
    }).where(eq(auditsTable.id, id));
    await publish(id);
  } catch (err) {
    const message = err instanceof ExternalError && err.code === 404 ? err.message
      : err instanceof ExternalError ? `External lookup failed (${err.code}). Your input is preserved. Try again or paste a manifest.`
      : "Audit could not complete. Check the manifest format, or try a smaller repository.";
    await db.transaction(async (tx) => {
      await tx.update(stepsTable).set({ status: "failed", duration_ms: performance.now() - currentStart, summary: message, detail_json: { output: { error: message, retry_available: true, simulated_failure: failure } } })
        .where(and(eq(stepsTable.audit_id, id), eq(stepsTable.step_number, currentStep)));
      await tx.update(auditsTable).set({ status: "failed", error: message, total_duration_ms: performance.now() - start, coverage: "Audit failed; no merge-readiness conclusion can be drawn." }).where(eq(auditsTable.id, id));
    });
    await publish(id);
  } finally {
    input.token = undefined;
    input.manifest = undefined;
  }
}

export function logWorkerFailure() {
  // Never log an exception object: outbound fetch exceptions may contain credentials.
  logger.error("Audit persistence failed; run will be marked interrupted on restart.");
}
