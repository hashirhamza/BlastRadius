import { randomUUID } from "node:crypto";
import type { Finding } from "./audit-store";

export interface Dependency {
  name: string;
  declared: string;
  version?: string;
  ecosystem: "npm" | "PyPI";
}
export interface ParsedManifest {
  name: string;
  dependencies: Dependency[];
  findings: Finding[];
  warnings: string[];
}

export function parseManifest(content: string, type: string): ParsedManifest {
  const result: ParsedManifest = { name: "Pasted requirements.txt", dependencies: [], findings: [], warnings: [] };
  if (type === "package.json") {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(content);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    } catch { throw new Error("Enter a valid package.json object."); }
    result.name = typeof data.name === "string" ? data.name.slice(0, 200) : "Pasted package.json";
    const deps = new Map<string, string>();
    for (const group of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const values = data[group];
      if (values && typeof values === "object" && !Array.isArray(values)) {
        for (const [name, range] of Object.entries(values)) {
          if (typeof range === "string") deps.set(name, range);
        }
      }
    }
    for (const [name, declared] of deps) {
      const version = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(declared) ? declared : undefined;
      result.dependencies.push({ name, declared, version, ecosystem: "npm" });
    }
    if (data.workspaces) result.warnings.push("Workspace subdirectory manifests are not traversed; only root manifest dependencies are covered.");
  } else {
    const seen = new Set<string>();
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, "").trim();
      if (!line || line.startsWith("#")) continue;
      const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]+\])?\s*(.*)$/.exec(line);
      if (!m || /^(https?|git|file):/.test(line) || line.startsWith("-")) {
        result.warnings.push("Unsupported requirement directive or URL dependency omitted; includes, editable installs and VCS dependencies are not fetched.");
        continue;
      }
      const name = m[1]!.toLowerCase().replace(/[-_.]+/g, "-");
      const declared = m[2]!.split(";")[0]!.trim();
      const exact = /^==([0-9]+(?:\.[0-9A-Za-z]+)*(?:[+._-][0-9A-Za-z]+)*)$/.exec(declared);
      if (!seen.has(name)) result.dependencies.push({ name, declared: declared || "*", version: exact?.[1], ecosystem: "PyPI" });
      seen.add(name);
      if (line.includes(";")) result.warnings.push("Environment markers were conservatively included, not evaluated for a deployment environment.");
    }
  }
  if (!result.dependencies.length) result.warnings.push("No supported dependencies found in the supplied manifest.");
  if (result.dependencies.length > 300) {
    result.warnings.push(`Scan limited to 300 of ${result.dependencies.length} direct dependencies.`);
    result.dependencies = result.dependencies.slice(0, 300);
  }
  result.warnings = [...new Set(result.warnings)];
  for (const d of result.dependencies) {
    if (!d.version) result.findings.push({
      id: randomUUID(), type: "unpinned", severity: "medium",
      title: `Pin ${d.name} to an exact version`,
      description: `Declared ${d.declared.slice(0, 120)}. Ranges, wildcards and indirect sources can change between installs. Review and commit a lockfile.`,
      package_name: d.name, version: d.declared.slice(0, 120),
    });
  }
  return result;
}

export function applyNpmLock(parsed: ParsedManifest, content: string) {
  try {
    const lock = JSON.parse(content);
    let resolved = 0;
    for (const d of parsed.dependencies) {
      const v = lock.packages?.[`node_modules/${d.name}`]?.version ?? lock.dependencies?.[d.name]?.version;
      if (typeof v === "string" && /^\d+\.\d+\.\d+/.test(v)) {
        d.version = v; resolved++;
      }
    }
    return resolved;
  } catch { parsed.warnings.push("package-lock.json could not be parsed; only exact manifest versions can be queried."); return 0; }
}

export function riskyFileFindings(paths: string[]): Finding[] {
  return [...new Set(paths)].filter((p) => /(^|\/)(auth|authentication|migrations?)(\/|$)|(^|\/)\.env(?:\.|$)|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|uv\.lock|Pipfile\.lock)$/.test(p))
    .slice(0, 100).map((path) => ({
      id: randomUUID(), type: "risky_file" as const, severity: /(^|\/)\.env/.test(path) ? "high" : "medium",
      title: `Review sensitive change: ${path}`,
      description: "This changed-file path affects authentication, schema, configuration, or dependency resolution. Review the actual diff before merging; source content was not inspected.",
    }));
}
