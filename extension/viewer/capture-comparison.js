export function indexStations(stations, field) {
  if (!field || !stations.length) return null;
  const rows = new Map();
  for (const station of stations) {
    const id = String(station.row.rec[field] ?? '').trim().toUpperCase();
    if (!id || rows.has(id)) return null;
    rows.set(id, station.cat);
  }
  return Array.from(rows).sort(([a], [b]) => a.localeCompare(b));
}

export function changes(before, after) {
  const old = new Map(before), current = new Map(after);
  const result = [];
  for (const [id, status] of current) {
    if (!old.has(id)) result.push([id, 'First seen', status]);
    else if (old.get(id) !== status) result.push([id, old.get(id), status]);
  }
  for (const [id, status] of old) {
    if (!current.has(id)) result.push([id, status, 'Missing from capture']);
  }
  return result;
}
