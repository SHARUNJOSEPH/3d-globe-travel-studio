import type { ParseResult, RawLocationPoint, TimelineFormat } from '../types';

function isValidLatLon(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
  // Filter Null Island (0, 0) glitches
  if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) return false;
  return true;
}

export function parseLatLngValue(raw: unknown): { lat: number; lon: number } | null {
  if (!raw) return null;

  if (typeof raw === 'string') {
    const cleaned = raw.trim();
    // "geo:37.375163,-122.046013"
    if (cleaned.startsWith('geo:')) {
      const parts = cleaned.slice(4).split(',');
      if (parts.length >= 2) {
        const lat = Number.parseFloat(parts[0]);
        const lon = Number.parseFloat(parts[1]);
        return isValidLatLon(lat, lon) ? { lat, lon } : null;
      }
    }
    // "37.4220°, -122.0841°" or "37.4220, -122.0841"
    const stripped = cleaned.replace(/°/g, '');
    const parts = stripped.split(',');
    if (parts.length >= 2) {
      const lat = Number.parseFloat(parts[0]);
      const lon = Number.parseFloat(parts[1]);
      return isValidLatLon(lat, lon) ? { lat, lon } : null;
    }
    return null;
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.latitudeE7 === 'number' && typeof obj.longitudeE7 === 'number') {
      const lat = obj.latitudeE7 / 1e7;
      const lon = obj.longitudeE7 / 1e7;
      return isValidLatLon(lat, lon) ? { lat, lon } : null;
    }
    if (typeof obj.latE7 === 'number' && typeof obj.lngE7 === 'number') {
      const lat = obj.latE7 / 1e7;
      const lon = obj.lngE7 / 1e7;
      return isValidLatLon(lat, lon) ? { lat, lon } : null;
    }
    if (typeof obj.latitude === 'number' && typeof obj.longitude === 'number') {
      return isValidLatLon(obj.latitude, obj.longitude)
        ? { lat: obj.latitude, lon: obj.longitude }
        : null;
    }
    if (typeof obj.lat === 'number' && typeof obj.lng === 'number') {
      return isValidLatLon(obj.lat, obj.lng) ? { lat: obj.lat, lon: obj.lng } : null;
    }
    if (typeof obj.lat === 'number' && typeof obj.lon === 'number') {
      return isValidLatLon(obj.lat, obj.lon) ? { lat: obj.lat, lon: obj.lon } : null;
    }
    if (obj.latLng !== undefined) {
      return parseLatLngValue(obj.latLng);
    }
    if (obj.LatLng !== undefined) {
      return parseLatLngValue(obj.LatLng);
    }
    if (obj.point !== undefined) {
      return parseLatLngValue(obj.point);
    }
  }

  return null;
}

function parseTimestampMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && raw.trim().length >= 10) {
      return num > 1e12 ? num : num * 1000;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function extractSemanticSegments(segments: unknown[]): RawLocationPoint[] {
  const pts: RawLocationPoint[] = [];
  let syntheticTime = Date.now() - segments.length * 3_600_000;

  for (const item of segments) {
    if (!item || typeof item !== 'object') continue;
    const seg = item as Record<string, unknown>;
    const startMs = parseTimestampMs(seg.startTime, syntheticTime);
    const endMs = parseTimestampMs(seg.endTime, startMs + 600_000);
    syntheticTime = endMs;

    // 1. Visit segment (highest signal!)
    if (seg.visit && typeof seg.visit === 'object') {
      const visit = seg.visit as Record<string, unknown>;
      const prob = Number(visit.probability ?? 1);
      if (Number.isFinite(prob) && prob < 0.05) continue;

      const top = visit.topCandidate as Record<string, unknown> | undefined;
      const coords =
        parseLatLngValue(top?.placeLocation) ||
        parseLatLngValue(top) ||
        parseLatLngValue(visit.placeLocation);

      if (coords) {
        const semType = typeof top?.semanticType === 'string' ? top.semanticType : '';
        const placeName =
          typeof top?.placeName === 'string' && !['HOME', 'WORK', 'UNKNOWN'].includes(top.placeName.toUpperCase())
            ? top.placeName
            : undefined;
        pts.push({
          lat: coords.lat,
          lon: coords.lon,
          timestampMs: startMs,
          placeName,
          sourceKind: semType || 'visit'
        });
        continue;
      }
    }

    // 2. Activity segment (start & end coordinates)
    if (seg.activity && typeof seg.activity === 'object') {
      const act = seg.activity as Record<string, unknown>;
      const startCoords = parseLatLngValue(act.start);
      const endCoords = parseLatLngValue(act.end);
      if (startCoords) {
        pts.push({
          lat: startCoords.lat,
          lon: startCoords.lon,
          timestampMs: startMs,
          sourceKind: 'activity_start'
        });
      }
      if (endCoords) {
        pts.push({
          lat: endCoords.lat,
          lon: endCoords.lon,
          timestampMs: endMs,
          sourceKind: 'activity_end'
        });
      }
      if (startCoords || endCoords) continue;
    }

    // 3. TimelinePath points (fallback if visit/activity absent)
    if (Array.isArray(seg.timelinePath) && seg.timelinePath.length > 0) {
      const first = seg.timelinePath[0] as Record<string, unknown> | undefined;
      const last = seg.timelinePath[seg.timelinePath.length - 1] as Record<string, unknown> | undefined;
      const c1 = parseLatLngValue(first?.point);
      const c2 = parseLatLngValue(last?.point);
      if (c1) {
        pts.push({
          lat: c1.lat,
          lon: c1.lon,
          timestampMs: parseTimestampMs(first?.time, startMs),
          sourceKind: 'path'
        });
      }
      if (c2 && seg.timelinePath.length > 1) {
        pts.push({
          lat: c2.lat,
          lon: c2.lon,
          timestampMs: parseTimestampMs(last?.time, endMs),
          sourceKind: 'path'
        });
      }
    }
  }

  return pts;
}

function extractRecordsLocations(locations: unknown[]): RawLocationPoint[] {
  const pts: RawLocationPoint[] = [];
  // For massive raw GPS histories (e.g. 500k pings), sample stride while preserving spatial jumps
  const maxKeep = 25000;
  const stride = locations.length > maxKeep ? Math.ceil(locations.length / maxKeep) : 1;
  let lastKeptLat = NaN;
  let lastKeptLon = NaN;

  for (let i = 0; i < locations.length; i++) {
    const loc = locations[i];
    if (!loc || typeof loc !== 'object') continue;
    const obj = loc as Record<string, unknown>;
    const coords = parseLatLngValue(obj);
    if (!coords) continue;

    // Keep if on stride OR if coordinates jumped > ~0.15 deg (~15 km) so flights aren't skipped!
    const jumped =
      Number.isNaN(lastKeptLat) ||
      Math.abs(coords.lat - lastKeptLat) > 0.15 ||
      Math.abs(coords.lon - lastKeptLon) > 0.15;
    if (i % stride !== 0 && !jumped) continue;

    const ts = parseTimestampMs(obj.timestamp ?? obj.timestampMs, Date.now() - (locations.length - i) * 60_000);
    pts.push({
      lat: coords.lat,
      lon: coords.lon,
      timestampMs: ts,
      sourceKind: 'records'
    });
    lastKeptLat = coords.lat;
    lastKeptLon = coords.lon;
  }

  return pts;
}

function extractSemanticTimelineObjects(objects: unknown[]): RawLocationPoint[] {
  const pts: RawLocationPoint[] = [];
  let syntheticTime = Date.now() - objects.length * 3_600_000;

  for (const item of objects) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    if (obj.placeVisit && typeof obj.placeVisit === 'object') {
      const pv = obj.placeVisit as Record<string, unknown>;
      const loc = pv.location as Record<string, unknown> | undefined;
      const coords = parseLatLngValue(loc) || parseLatLngValue(pv.centerLatE7 !== undefined ? { latE7: pv.centerLatE7, lngE7: pv.centerLngE7 } : null);
      if (coords) {
        const dur = pv.duration as Record<string, unknown> | undefined;
        const ts = parseTimestampMs(dur?.startTimestamp ?? dur?.startTimestampMs, syntheticTime);
        syntheticTime = ts + 600_000;
        const rawName = typeof loc?.name === 'string' ? loc.name.trim() : undefined;
        pts.push({
          lat: coords.lat,
          lon: coords.lon,
          timestampMs: ts,
          placeName: rawName && !['Home', 'Work'].includes(rawName) ? rawName : undefined,
          sourceKind: 'placeVisit'
        });
      }
      continue;
    }

    if (obj.activitySegment && typeof obj.activitySegment === 'object') {
      const act = obj.activitySegment as Record<string, unknown>;
      const dur = act.duration as Record<string, unknown> | undefined;
      const startMs = parseTimestampMs(dur?.startTimestamp ?? dur?.startTimestampMs, syntheticTime);
      const endMs = parseTimestampMs(dur?.endTimestamp ?? dur?.endTimestampMs, startMs + 600_000);
      syntheticTime = endMs;

      const s = parseLatLngValue(act.startLocation);
      const e = parseLatLngValue(act.endLocation);
      if (s) pts.push({ lat: s.lat, lon: s.lon, timestampMs: startMs, sourceKind: 'activitySegment' });
      if (e) pts.push({ lat: e.lat, lon: e.lon, timestampMs: endMs, sourceKind: 'activitySegment' });
    }
  }

  return pts;
}

function extractGeoJsonPoints(geojson: Record<string, unknown>): RawLocationPoint[] {
  const pts: RawLocationPoint[] = [];
  const now = Date.now();
  let seq = 0;

  const pushCoord = (coord: unknown, props?: Record<string, unknown>) => {
    if (!Array.isArray(coord) || coord.length < 2) return;
    const lon = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!isValidLatLon(lat, lon)) return;
    const ts = parseTimestampMs(
      props?.timestamp ?? props?.time ?? props?.date ?? props?.startTime,
      now - (1000 - seq++) * 86_400_000
    );
    const nameHint =
      typeof props?.city === 'string'
        ? props.city
        : typeof props?.name === 'string'
          ? props.name
          : typeof props?.place === 'string'
            ? props.place
            : undefined;
    const countryHint = typeof props?.country === 'string' ? props.country : undefined;
    pts.push({
      lat,
      lon,
      timestampMs: ts,
      placeName: nameHint,
      countryHint,
      sourceKind: 'geojson'
    });
  };

  const visitGeom = (geom: Record<string, unknown> | undefined, props?: Record<string, unknown>) => {
    if (!geom) return;
    const type = String(geom.type || '');
    const coords = geom.coordinates;
    if (type === 'Point') pushCoord(coords, props);
    else if (type === 'MultiPoint' && Array.isArray(coords)) {
      coords.forEach((c) => pushCoord(c, props));
    } else if (type === 'LineString' && Array.isArray(coords)) {
      coords.forEach((c) => pushCoord(c, props));
    } else if (type === 'MultiLineString' && Array.isArray(coords)) {
      coords.forEach((line) => {
        if (Array.isArray(line)) line.forEach((c) => pushCoord(c, props));
      });
    } else if (type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach((g) => visitGeom(g as Record<string, unknown>, props));
    }
  };

  if (geojson.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    for (const f of geojson.features) {
      if (!f || typeof f !== 'object') continue;
      const feat = f as Record<string, unknown>;
      visitGeom(feat.geometry as Record<string, unknown> | undefined, feat.properties as Record<string, unknown> | undefined);
    }
  } else if (geojson.type === 'Feature') {
    visitGeom(geojson.geometry as Record<string, unknown> | undefined, geojson.properties as Record<string, unknown> | undefined);
  } else {
    visitGeom(geojson);
  }

  return pts;
}

function extractRawSignals(signals: unknown[]): RawLocationPoint[] {
  const pts: RawLocationPoint[] = [];
  const maxKeep = 25000;
  const stride = signals.length > maxKeep ? Math.ceil(signals.length / maxKeep) : 1;
  let lastLat = NaN;
  let lastLon = NaN;

  for (let i = 0; i < signals.length; i++) {
    const item = signals[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const pos = (obj.position && typeof obj.position === 'object' ? obj.position : obj) as Record<
      string,
      unknown
    >;
    const coords = parseLatLngValue(pos.LatLng ?? pos.latLng ?? pos.point ?? pos);
    if (!coords) continue;

    const jumped =
      Number.isNaN(lastLat) ||
      Math.abs(coords.lat - lastLat) > 0.15 ||
      Math.abs(coords.lon - lastLon) > 0.15;
    if (i % stride !== 0 && !jumped) continue;

    const ts = parseTimestampMs(
      pos.timestamp ?? obj.timestamp ?? obj.time,
      Date.now() - (signals.length - i) * 60_000
    );
    pts.push({
      lat: coords.lat,
      lon: coords.lon,
      timestampMs: ts,
      sourceKind: 'rawSignals'
    });
    lastLat = coords.lat;
    lastLon = coords.lon;
  }
  return pts;
}

export function parseLocationJson(rawText: string, fileName = 'Timeline.json'): ParseResult {
  const cleanText = rawText.replace(/^\uFEFF/, '').trim();
  if (cleanText.startsWith('PK')) {
    throw new Error('This looks like a ZIP archive. Please unzip it first and upload the .json file inside.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanText) as unknown;
  } catch {
    throw new Error(`Could not parse "${fileName}" as valid JSON. Please check that it is an uncompressed .json or .geojson file.`);
  }

  let format: TimelineFormat = 'timeline_json';
  let formatLabel = 'Timeline.json';
  let rawPoints: RawLocationPoint[] = [];

  if (Array.isArray(parsed)) {
    const sample = parsed.slice(0, 25);
    const looksSemantic = sample.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        ('visit' in item || 'activity' in item || 'timelinePath' in item || 'startTime' in item)
    );
    if (looksSemantic) {
      format = 'timeline_json';
      formatLabel = 'Timeline (iOS / Semantic Array)';
      rawPoints = extractSemanticSegments(parsed);
    } else {
      format = 'records_json';
      formatLabel = 'Records Array';
      rawPoints = extractRecordsLocations(parsed);
    }
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.semanticSegments)) {
      format = 'timeline_json';
      formatLabel = 'Timeline.json (semanticSegments)';
      rawPoints = extractSemanticSegments(obj.semanticSegments);
      if (rawPoints.length === 0 && Array.isArray(obj.rawSignals)) {
        formatLabel = 'Timeline.json (rawSignals)';
        rawPoints = extractRawSignals(obj.rawSignals);
      }
    } else if (Array.isArray(obj.rawSignals)) {
      format = 'timeline_json';
      formatLabel = 'Timeline.json (rawSignals)';
      rawPoints = extractRawSignals(obj.rawSignals);
    } else if (Array.isArray(obj.locations)) {
      format = 'records_json';
      formatLabel = 'Records.json';
      rawPoints = extractRecordsLocations(obj.locations);
    } else if (Array.isArray(obj.timelineObjects)) {
      format = 'semantic_json';
      formatLabel = 'Semantic Location History';
      rawPoints = extractSemanticTimelineObjects(obj.timelineObjects);
    } else if (
      obj.type === 'FeatureCollection' ||
      obj.type === 'Feature' ||
      obj.type === 'Point' ||
      obj.type === 'LineString'
    ) {
      format = 'geojson';
      formatLabel = 'GeoJSON';
      rawPoints = extractGeoJsonPoints(obj);
    } else if (Array.isArray(obj.points) || Array.isArray(obj.items) || Array.isArray(obj.records)) {
      const list = (obj.points || obj.items || obj.records) as unknown[];
      format = 'records_json';
      formatLabel = 'Location Records';
      rawPoints = extractRecordsLocations(list);
    }
  }

  if (rawPoints.length === 0) {
    throw new Error(
      'No valid location coordinates found. Supported formats: Google Timeline.json (semanticSegments / rawSignals), Records.json, Semantic timelineObjects, or GeoJSON.'
    );
  }

  rawPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  let minDateMs = Infinity;
  let maxDateMs = -Infinity;
  for (const pt of rawPoints) {
    if (pt.timestampMs < minDateMs) minDateMs = pt.timestampMs;
    if (pt.timestampMs > maxDateMs) maxDateMs = pt.timestampMs;
  }

  return {
    format,
    formatLabel,
    rawPoints,
    minDateMs,
    maxDateMs,
    fileName
  };
}
