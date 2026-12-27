export type ColorTheme = 'cyan' | 'gold';

export type LabelMode = 'flag_name' | 'flag_only' | 'name_only';

export type DatePreset = '1Y' | '2Y' | 'ALL' | 'CUSTOM';

export type TimelineFormat =
  | 'timeline_json'
  | 'records_json'
  | 'semantic_json'
  | 'geojson'
  | 'sample';

export interface RawLocationPoint {
  lat: number;
  lon: number;
  timestampMs: number;
  placeName?: string;
  countryHint?: string;
  countryIso2?: string;
  sourceKind?: string;
}

export interface TravelStop {
  id: string;
  lat: number;
  lon: number;
  timestampMs: number;
  city: string;
  country: string;
  countryIso2: string;
  countryNumericId: string;
  displayName: string;
  labelShort: string;
  visitCount: number;
  isNewCountry: boolean;
  distanceFromPrevKm: number;
}

export interface HopSegment {
  index: number;
  from: TravelStop;
  to: TravelStop;
  distanceKm: number;
  angularDistanceRad: number;
  /** Total duration of this segment (flight + arrival dwell) in normalized [0..1] timeline or seconds */
  durationSec: number;
  /** Normalized fraction [0..1] of segment spent in flight vs arrival dwell */
  flightFraction: number;
  startTimeSec: number;
  endTimeSec: number;
}

export interface StudioConfig {
  minHopDistanceKm: number;
  datePreset: DatePreset;
  customStartIso: string;
  customEndIso: string;
  colorTheme: ColorTheme;
  labelMode: LabelMode;
  arrivalZoom: number;
  durationSec: 30 | 60 | 90;
}

export interface ParseResult {
  format: TimelineFormat;
  formatLabel: string;
  rawPoints: RawLocationPoint[];
  minDateMs: number;
  maxDateMs: number;
  fileName: string;
}

export interface ProcessedRoute {
  stops: TravelStop[];
  hops: HopSegment[];
  countryCount: number;
  hopCount: number;
  rawCountInRange: number;
  totalDistanceKm: number;
}
