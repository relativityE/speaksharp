/**
 * Shadow classification for a proposed HIGH gate restricted to packages reachable
 * from production/optional root dependencies in the exact pnpm lockfile.
 * Does not change today's CRITICAL/UNKNOWN gate. Non-production reachability is
 * not proof of non-exploitability; the full-lock gate remains independent.
 */
import { severityOf } from './sca-severity.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pkgKey = (name, version) => `${name}@${version}`;
const validName = name => typeof name === 'string' && /^(?:@[^/\s]+\/)?[^@/\s]+$/.test(name);
const validVersion = version => typeof version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)*$/.test(version);
const record = (value, field) => {
  if (value === undefined) return {};
  if (!object(value)) throw new Error(`Invalid production inventory: ${field}`);
  return value;
};

/** pnpm list --prod --depth Infinity --json --lockfile-only, using the pinned package manager. */
export function productionLockInventory(list, manifest) {
  if (!Array.isArray(list) || list.length !== 1 || !object(list[0])
      || list[0].name !== manifest?.name || list[0].version !== manifest?.version) {
    throw new Error('Production inventory is missing or belongs to a different project');
  }
  const root = list[0];
  const declared = record(manifest.dependencies, 'manifest dependencies');
  const optional = record(manifest.optionalDependencies, 'manifest optionalDependencies');
  const deps = record(root.dependencies, 'dependencies');
  const opts = record(root.optionalDependencies, 'optionalDependencies');
  // pnpm may list shared optional dependencies in a different root bucket, but
  // every declared production root name must be present, and no dev root admitted.
  const expected = new Set([...Object.keys(declared), ...Object.keys(optional)]);
  const actual = new Set([...Object.keys(deps), ...Object.keys(opts)]);
  if (!expected.size || expected.size !== actual.size || [...expected].some(name => !actual.has(name))) {
    throw new Error('Production lock inventory does not cover exactly the declared production roots');
  }
  const keys = new Set();
  let entries = 0;
  function visit(nodes, field) {
    for (const [declaredName, entry] of Object.entries(record(nodes, field))) {
      if (!validName(declaredName) || !object(entry) || !validName(entry.from) || !validVersion(entry.version)) {
        throw new Error('Production lock inventory contains an unresolved package identity');
      }
      // from identifies the real package in case of a pinned npm alias.
      keys.add(pkgKey(entry.from, entry.version));
      if (++entries > 100000) throw new Error('Production inventory exceeds bounded traversal');
      visit(entry.dependencies, 'transitive dependencies');
      visit(entry.optionalDependencies, 'transitive optionalDependencies');
    }
  }
  visit(deps, 'root dependencies');
  visit(opts, 'root optionalDependencies');
  return keys;
}

/** Report HIGH advisory package/version pairs, preserving source scope and aliases. */
export function classifyProductionHigh(data, keys) {
  if (!data || !Array.isArray(data.results) || !(keys instanceof Set) || keys.size === 0) {
    throw new Error('HIGH assessment needs complete scanner results and production inventory');
  }
  const production = new Map(), otherLock = new Map();
  let observedPackages = 0;
  for (const result of data.results) {
    if (!Array.isArray(result?.packages)) throw new Error('Scanner result packages unavailable');
    for (const item of result.packages) {
      observedPackages += 1;
      if (!Array.isArray(item?.vulnerabilities)) throw new Error('Scanner vulnerability list unavailable');
      for (const advisory of item.vulnerabilities) {
        if (severityOf(advisory) !== 'HIGH') continue;
        const name = item.package?.name, version = item.package?.version;
        if (!validName(name) || !validVersion(version) || typeof advisory.id !== 'string' || !advisory.id) {
          throw new Error('Cannot establish scope of HIGH advisory package or identity');
        }
        const aliases = [advisory.id, ...(Array.isArray(advisory.aliases) ? advisory.aliases : [])].filter(id => typeof id === 'string' && id);
        const id = aliases.find(a => /^GHSA-/i.test(a)) ?? advisory.id;
        const key = pkgKey(name, version);
        const bucket = keys.has(key) ? production : otherLock;
        const pair = `${id}:${key}`;
        const prior = bucket.get(pair);
        bucket.set(pair, {id, package: name, version, occurrences: (prior?.occurrences ?? 0) + 1});
      }
    }
  }
  // OSV v1 JSON can contain no alert packages on a clean scan. An empty list is an
  // observation about this report, not proof of package coverage or a release verdict.
  // Producer exit status and exact lockfile/output binding are needed for that.
  return {
    observedScannerPackages: observedPackages, productionPackages: keys.size, productionHigh: [...production.values()], otherLockHigh: [...otherLock.values()],
    observedProductionHighPairs: production.size, observedOtherLockHighPairs: otherLock.size,
    // No new or inherited exception silently approves a HIGH in production.
    policy: 'shadow: report production-lock HIGH; current critical/unknown gate unchanged',
  };
}
