import type { HopSegment, ParseResult, ProcessedRoute, StudioConfig, TravelStop } from '../types';
import { angularDistanceRad, haversineKm, latLonToVec3 } from '../geo/spherical';
import { resolveLocationOffline } from '../geo/offlineGeocoder';

const DAY_MS = 86_400_000;

export function computeDateWindow(
  parseResult: ParseResult,
  config: Pick<StudioConfig, 'datePreset' | 'customStartIso' | 'customEndIso'>
): { startMs: number; endMs: number } {
  const dataMin = parseResult.minDateMs;
  const dataMax = parseResult.maxDateMs;

  if (config.datePreset === 'ALL') {
    return { startMs: dataMin, endMs: dataMax };
  }
  if (config.datePreset === '1Y') {
    return { startMs: Math.max(dataMin, dataMax - 365 * DAY_MS), endMs: dataMax };
  }
  if (config.datePreset === '2Y') {
    return { startMs: Math.max(dataMin, dataMax - 730 * DAY_MS), endMs: dataMax };
  }

  // CUSTOM
  const parsedStart = config.customStartIso ? Date.parse(config.customStartIso) : NaN;
  let parsedEnd = config.customEndIso ? Date.parse(config.customEndIso) : NaN;
  if (Number.isFinite(parsedEnd) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(config.customEndIso.trim())) {
    parsedEnd += 59_999;
  }
  const startMs = Number.isFinite(parsedStart) ? parsedStart : dataMin;
  const endMs = Number.isFinite(parsedEnd) ? parsedEnd : dataMax;
  return startMs <= endMs ? { startMs, endMs } : { startMs: endMs, endMs: startMs };
}

/**
 * Estimates Van Wijk & Nuij perceptual arc length so long transcontinental flights
 * get proportional airtime while local/regional hops remain crisp and punchy.
 */
function estimateSegmentWeight(distanceKm: number, angularRad: number): number {
  const distFactor = Math.log1p(distanceKm / 140);
  const angleFactor = Math.sqrt(Math.max(0.05, angularRad));
  return 1.2 + 0.85 * distFactor + 0.9 * angleFactor;
}

export function processRoute(parseResult: ParseResult, config: StudioConfig): ProcessedRoute {
  const { startMs, endMs } = computeDateWindow(parseResult, config);
  const filteredPoints = parseResult.rawPoints.filter(
    (p) => p.timestampMs >= startMs && p.timestampMs <= endMs
  );

  if (filteredPoints.length === 0) {
    return {
      stops: [],
      hops: [],
      countryCount: 0,
      hopCount: 0,
      rawCountInRange: 0,
      totalDistanceKm: 0
    };
  }

  const stops: TravelStop[] = [];
  const seenCountries = new Set<string>();
  const minDist = Math.max(0, config.minHopDistanceKm);

  for (let i = 0; i < filteredPoints.length; i++) {
    const pt = filteredPoints[i];
    const prev = stops.length > 0 ? stops[stops.length - 1] : null;
    const distKm = prev ? haversineKm(prev.lat, prev.lon, pt.lat, pt.lon) : 0;

    // Fast skip for tiny local GPS jitter under 2 km before polygon lookup
    if (prev && distKm < 2.0) {
      prev.visitCount += 1;
      continue;
    }

    const geo = resolveLocationOffline(
      pt.lat,
      pt.lon,
      pt.placeName,
      pt.countryHint,
      pt.countryIso2
    );

    const countryKey = geo.countryIso2 || geo.country;
    const isCountryChange = prev ? countryKey !== (prev.countryIso2 || prev.country) : true;

    // Rule: "Merges local city movement under this distance unless entering a new country."
    if (prev && distKm < minDist && !isCountryChange) {
      prev.visitCount += 1;
      continue;
    }

    // Also guard against duplicate city/country jitter right on a border (< 5km same city name)
    if (prev && distKm < 5 && geo.city && geo.city === prev.city && !isCountryChange) {
      prev.visitCount += 1;
      continue;
    }

    const isNewCountry = !seenCountries.has(countryKey);
    seenCountries.add(countryKey);

    stops.push({
      id: `stop-${stops.length}`,
      lat: pt.lat,
      lon: pt.lon,
      timestampMs: pt.timestampMs,
      city: geo.city,
      country: geo.country,
      countryIso2: geo.countryIso2,
      countryNumericId: geo.countryNumericId,
      displayName: geo.displayName,
      labelShort: geo.labelShort,
      visitCount: 1,
      isNewCountry,
      distanceFromPrevKm: distKm
    });
  }

  // Build HopSegments + allocate timeline seconds across intro + hops + finale hold
  const hops: HopSegment[] = [];
  let totalDistanceKm = 0;

  if (stops.length >= 2) {
    // Reserve opening globe-to-stop-1 establishing dive + subtle finale hold
    const totalSec = config.durationSec;
    const introSec = Math.min(3.8, totalSec * 0.085);
    const outroSec = Math.min(2.4, totalSec * 0.055);
    const activeSec = Math.max(4, totalSec - introSec - outroSec);

    const rawWeights: number[] = [];
    for (let i = 0; i < stops.length - 1; i++) {
      const from = stops[i];
      const to = stops[i + 1];
      const distKm = haversineKm(from.lat, from.lon, to.lat, to.lon);
      totalDistanceKm += distKm;
      const v0 = latLonToVec3(from.lat, from.lon, 1);
      const v1 = latLonToVec3(to.lat, to.lon, 1);
      const angularRad = angularDistanceRad(v0, v1);
      rawWeights.push(estimateSegmentWeight(distKm, angularRad));
    }

    const weightSum = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
    let cursor = introSec;

    for (let i = 0; i < stops.length - 1; i++) {
      const from = stops[i];
      const to = stops[i + 1];
      const distKm = haversineKm(from.lat, from.lon, to.lat, to.lon);
      const v0 = latLonToVec3(from.lat, from.lon, 1);
      const v1 = latLonToVec3(to.lat, to.lon, 1);
      const angularRad = angularDistanceRad(v0, v1);

      const segDur = (rawWeights[i] / weightSum) * activeSec;
      // Spend ~68% flying (zoom-out + transit + dive-in), ~32% settled on arrival to read/admire area
      const flightFraction = angularRad > 0.7 ? 0.72 : 0.65;

      hops.push({
        index: i,
        from,
        to,
        distanceKm: distKm,
        angularDistanceRad: angularRad,
        durationSec: segDur,
        flightFraction,
        startTimeSec: cursor,
        endTimeSec: cursor + segDur
      });
      cursor += segDur;
    }
  }

  return {
    stops,
    hops,
    countryCount: seenCountries.size,
    hopCount: hops.length,
    rawCountInRange: filteredPoints.length,
    totalDistanceKm
  };
}
