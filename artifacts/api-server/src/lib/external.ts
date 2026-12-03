import type { ParsedManifest } from "./dependencies";
import { parseManifest, applyNpmLock } from "./dependencies";
import type { Finding } from "./audit-store";
import { randomUUID } from "node:crypto";

export class ExternalError extends Error {
  constructor(public code: number, message: string) { super(message); }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function responseBody(response: Response, limit = 3_000_000) {
  if (Number(response.headers.get("content-length") || 0) > limit) throw new ExternalError(413, "External response exceeds scan size limit.");
  const reader = response.body?.getReader();
  if (!reader) return "";
  let total = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel(); throw new ExternalError(413, "External response exceeds scan size limit."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function request(url: string, init: RequestInit = {}, simulate?: number) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (simulate) throw new ExternalError(simulate, "Simulated service failure");
      const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ExternalError(response.status, `External service returned ${response.status}`);
      }
      return await responseBody(response);
    } catch (err) {
      const error = err instanceof ExternalError ? err : new ExternalError(408, "External service timed out or could not be reached.");
      if (attempt === 0 && [403, 429, 408, 500, 502, 503, 504].includes(error.code)) { await pause(400); continue; }
      throw error;
    }
  }
  throw new ExternalError(408, "External service unavailable");
}

export function parseGithubUrl(value: string) {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error("Enter a GitHub repository or pull request URL."); }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port || u.username || u.password || u.search || u.hash) throw new Error("Use an https://github.com repository or pull request URL without credentials or query parameters.");
  const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/pull\/(\d+))?\/?$/.exec(u.pathname);
  if (!match || match[1] === "." || match[1] === ".." || match[2] === "." || match[2] === "..") throw new Error("Use a repository URL or /pull/NUMBER URL.");
  return { owner: match[1]!, repo: match[2]!, pr: match[3] ? Number(match[3]) : undefined };
}

export interface FetchResult {
  parsed: ParsedManifest;
  paths: string[];
  recovered: boolean;
  notes: string[];
  metadata: Record<string, unknown>;
}

export async function fetchGithub(url: string, token: string | undefined, failure: string): Promise<FetchResult> {
  const { owner, repo, pr } = parseGithubUrl(url);
  const root = `https://api.github.com/repos/${owner}/${repo}`;
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "BlastRadius-auditor", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const simulation = failure === "github429" ? 429 : failure === "private404" ? 404 : undefined;
  const gh = async (path: string) => JSON.parse(await request(`${root}${path}`, { headers }, simulation));
  let ref = "HEAD";
  let paths: string[] = [];
  const notes: string[] = [];
  let recovered = false;
  let manifestContent = "";
  let manifestType = "package.json";
  let lockContent: string | undefined;
  try {
    const metadata = await gh("");
    ref = metadata.default_branch;
    if (pr) {
      const pull = await gh(`/pulls/${pr}`);
      // The base repository contents API accepts the PR head commit for accessible PR commits.
      ref = pull.head.sha;
      for (let page = 1; page <= 3; page++) {
        const files = await gh(`/pulls/${pr}/files?per_page=100&page=${page}`);
        paths.push(...files.map((f: { filename: string }) => f.filename));
        if (files.length < 100) break;
        if (page === 3) notes.push("PR file inspection limited to 300 changed paths.");
      }
      if (pull.changed_files > paths.length) notes.push(`Only ${paths.length} of ${pull.changed_files} PR changed paths inspected.`);
    } else notes.push("Repository scan has no change baseline; sensitive-file checks only apply to supplied changed paths or PRs.");
    const getContent = async (path: string) => {
      const data = await gh(`/contents/${path}?ref=${encodeURIComponent(ref)}`);
      if (data.encoding !== "base64" || !data.content) throw new ExternalError(422, "Manifest is too large or unsupported.");
      return Buffer.from(data.content, "base64").toString("utf8");
    };
    try { manifestContent = await getContent("package.json"); }
    catch (err) {
      if (!(err instanceof ExternalError) || err.code !== 404) throw err;
      manifestType = "requirements.txt"; manifestContent = await getContent("requirements.txt");
    }
    if (manifestType === "package.json") {
      try { lockContent = await getContent("package-lock.json"); }
      catch (err) {
        if (!(err instanceof ExternalError) || err.code !== 404) throw err;
        notes.push("No root package-lock.json available; non-exact manifest ranges are not queried against OSV.");
      }
    }
  } catch (err) {
    if (!(err instanceof ExternalError)) throw err;
    if (err.code === 404) throw new ExternalError(404, "GitHub repository, pull request or supported root manifest is private or missing. Enter a temporary read-only token or paste package.json / requirements.txt.");
    if (![403, 429, 408, 500, 502, 503, 504].includes(err.code)) throw err;
    recovered = true;
    notes.push(`GitHub API failed after one retry (${err.code}); recovered via raw.githubusercontent.com without sending the token.`);
    if (pr && !paths.length) notes.push("PR diff unavailable after GitHub API failure; raw-content fallback cannot recover changed-file paths.");
    // HEAD is GitHub's default branch alias when API metadata was unavailable.
    const rawRoot = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}`;
    const raw = (path: string) => request(`${rawRoot}/${path}`);
    try { manifestContent = await raw("package.json"); manifestType = "package.json"; }
    catch (rawErr) {
      if (!(rawErr instanceof ExternalError) || rawErr.code !== 404) throw rawErr;
      manifestContent = await raw("requirements.txt"); manifestType = "requirements.txt";
    }
    if (manifestType === "package.json") {
      try { lockContent = await raw("package-lock.json"); }
      catch { notes.push("Raw lockfile unavailable; unresolved dependency ranges are not queried."); }
    }
  }
  const parsed = parseManifest(manifestContent, manifestType);
  const resolved = lockContent ? applyNpmLock(parsed, lockContent) : 0;
  if (pr && ref === "HEAD") notes.push("Fallback scanned the default branch, not the requested PR head. PR dependency coverage is incomplete.");
  return { parsed, paths, recovered, notes, metadata: { repository: `${owner}/${repo}`, pull_request: pr ?? null, ref, manifest_type: manifestType, lockfile_resolved: resolved, changed_paths: paths, scope: "Root direct dependencies only; not all workspaces or transitive dependencies" } };
}

export async function scanOsv(parsed: ParsedManifest, simulate: boolean) {
  const exact = parsed.dependencies.filter((d) => d.version);
  const findings: Finding[] = [];
  let recovered = false;
  const notes: string[] = [];
  if (exact.length || simulate) {
    try {
      const data = JSON.parse(await request("https://api.osv.dev/v1/querybatch", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queries: exact.map((d) => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: d.version })) }),
      }, simulate ? 408 : undefined));
      if (!Array.isArray(data.results) || data.results.length !== exact.length) throw new ExternalError(502, "Invalid OSV response");
      const matches: { dep: (typeof exact)[number]; id: string }[] = [];
      for (let i = 0; i < exact.length; i++) for (const v of data.results[i]?.vulns ?? []) matches.push({ dep: exact[i]!, id: v.id });
      const uniqueIds = [...new Set(matches.map((m) => m.id))].slice(0, 40);
      const details = new Map<string, Record<string, any>>();
      // Bound parallel advisory expansion; batch lookup remains the source of match truth.
      for (let i = 0; i < uniqueIds.length; i += 8) {
        await Promise.all(uniqueIds.slice(i, i + 8).map(async (id) => {
          try {
            details.set(id, JSON.parse(await request(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`)));
          } catch { /* Match is retained even when optional enrichment fails. */ }
        }));
      }
      if (matches.length > 100) notes.push(`Report limited to 100 of ${matches.length} package-advisory matches.`);
      for (const { dep, id } of matches.slice(0, 100)) {
        const detail = details.get(id);
        const rawSeverity = String(detail?.database_specific?.severity ?? "").toLowerCase();
        const severity = ["critical", "high", "medium", "low"].includes(rawSeverity) ? rawSeverity : rawSeverity === "moderate" ? "medium" : "unknown";
        const aliases = (detail?.aliases ?? []).filter((a: string) => a.startsWith("CVE-")).join(", ");
        findings.push({
          id: randomUUID(), type: "vulnerability", severity,
          title: `${dep.name}@${dep.version}: ${aliases || id}`,
          description: String(detail?.summary ?? `Known vulnerability ${id} affects this exact package version. Severity metadata unavailable.`).slice(0, 1500),
          package_name: dep.name, version: dep.version, advisory_id: id,
          url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
        });
      }
    } catch {
      recovered = true;
      notes.push("OSV unavailable after one retry. Static checks completed; vulnerability coverage is unavailable, not clean.");
    }
  }
  const unresolved = parsed.dependencies.length - exact.length;
  if (unresolved) notes.push(`${unresolved} unresolved version ranges were excluded from OSV; provide an exact pin or supported npm lockfile.`);
  if (!exact.length && !simulate) notes.push("No exact dependency versions available for OSV lookup.");
  return { findings, recovered, notes, queried: recovered ? 0 : exact.length, exact_count: exact.length };
}
