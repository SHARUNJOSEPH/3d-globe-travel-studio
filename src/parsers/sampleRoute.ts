import type { ParseResult } from '../types';
import { parseLocationJson } from './timelineParser';

interface SampleStopSeed {
  place: string;
  lat: number;
  lon: number;
  monthsAgo: number;
}

/**
 * Curated multi-continent route exercising:
 * - Short European regional hops (London -> Paris -> Milan -> Rome)
 * - Medium Mediterranean & Gulf crossings (Rome -> Athens -> Cairo -> Dubai)
 * - Long transcontinental / transoceanic flights (Dubai -> Mumbai -> Tokyo -> Honolulu -> San Francisco -> New York -> Reykjavik)
 */
const SAMPLE_STOPS: SampleStopSeed[] = [
  { place: 'London', lat: 51.5074, lon: -0.1278, monthsAgo: 21.5 },
  { place: 'Paris', lat: 48.8566, lon: 2.3522, monthsAgo: 20.0 },
  { place: 'Milan', lat: 45.4642, lon: 9.19, monthsAgo: 18.5 },
  { place: 'Rome', lat: 41.9028, lon: 12.4964, monthsAgo: 17.0 },
  { place: 'Athens', lat: 37.9838, lon: 23.7275, monthsAgo: 15.0 },
  { place: 'Cairo', lat: 30.0444, lon: 31.2357, monthsAgo: 13.5 },
  { place: 'Dubai', lat: 25.2048, lon: 55.2708, monthsAgo: 11.2 },
  { place: 'Mumbai', lat: 19.076, lon: 72.8777, monthsAgo: 9.4 },
  { place: 'Tokyo', lat: 35.6762, lon: 139.6503, monthsAgo: 7.2 },
  { place: 'Kyoto', lat: 35.0116, lon: 135.7681, monthsAgo: 6.7 },
  { place: 'Honolulu', lat: 21.3069, lon: -157.8583, monthsAgo: 4.9 },
  { place: 'San Francisco', lat: 37.7749, lon: -122.4194, monthsAgo: 3.1 },
  { place: 'New York', lat: 40.7128, lon: -74.006, monthsAgo: 1.6 },
  { place: 'Reykjavik', lat: 64.1466, lon: -21.9426, monthsAgo: 0.3 }
];

export function buildSampleTimelineJsonText(referenceNowMs = Date.now()): string {
  const monthMs = 30.4375 * 86_400_000;
  const semanticSegments = SAMPLE_STOPS.map((stop, idx) => {
    const startMs = Math.round(referenceNowMs - stop.monthsAgo * monthMs);
    const endMs = startMs + 3_600_000 * 6;
    return {
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      visit: {
        hierarchyLevel: 0,
        probability: 0.96,
        topCandidate: {
          placeId: `sample-${idx + 1}`,
          semanticType: 'TYPE_SEARCHED_ADDRESS',
          probability: 0.94,
          placeName: stop.place,
          placeLocation: {
            latLng: `${stop.lat.toFixed(4)}°, ${stop.lon.toFixed(4)}°`
          }
        }
      }
    };
  });

  return JSON.stringify({ semanticSegments }, null, 2);
}

export function createSampleParseResult(referenceNowMs = Date.now()): ParseResult {
  const jsonText = buildSampleTimelineJsonText(referenceNowMs);
  const parsed = parseLocationJson(jsonText, 'Sample_Timeline.json');
  return {
    ...parsed,
    format: 'sample',
    formatLabel: 'Default Globe Route (Timeline.json format)'
  };
}
