// withProbes returns the snapshot `raw` with the newest probe known for each
// model, from it or from the snapshot `old` it replaces. Not every publisher
// probes, and one that does not would wipe the results of the one that does.
// It returns null for a snapshot older than `old`: KV can serve a stale value
// for a minute after a write.
export function withProbes(raw, old) {
  const next = JSON.parse(raw);
  let last;
  try {
    last = JSON.parse(old);
  } catch {
    return raw;
  }
  if (Date.parse(next.updated) < Date.parse(last?.updated)) return null;
  const at = (p) => Date.parse(p?.at) || 0;
  const known = new Map((last?.models ?? []).map((m) => [m.id, m.probe]));
  for (const m of next.models ?? []) {
    const p = known.get(m.id);
    if (at(p) > at(m.probe)) m.probe = p;
  }
  return JSON.stringify(next);
}
