import type { ColorTheme } from '../types';

export interface ThemePalette {
  id: ColorTheme;
  name: string;
  spaceBg: string;
  oceanDeep: string;
  oceanShallow: string;
  landBase: string;
  landLit: string;
  coastline: string;
  borderLine: string;
  graticule: string;
  atmosphereRim: string;
  accentPrimary: string;
  accentSecondary: string;
  accentGlow: string;
  trailPast: string;
  countryHighlightFill: string;
  countryHighlightBorder: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  badgeSubtext: string;
}

export const THEME_PALETTES: Record<ColorTheme, ThemePalette> = {
  cyan: {
    id: 'cyan',
    name: 'Soft Cyan',
    spaceBg: '#040811',
    oceanDeep: '#071324',
    oceanShallow: '#0d223b',
    landBase: '#12263a',
    landLit: '#1a354f',
    coastline: '#2e6f95',
    borderLine: '#214d6d',
    graticule: '#183652',
    atmosphereRim: '#38bdf8',
    accentPrimary: '#38e8ff',
    accentSecondary: '#7dd3fc',
    accentGlow: 'rgba(56, 232, 255, 0.55)',
    trailPast: '#1e7898',
    countryHighlightFill: '#22d3ee',
    countryHighlightBorder: '#67e8f9',
    badgeBg: 'rgba(6, 16, 30, 0.84)',
    badgeBorder: 'rgba(56, 232, 255, 0.48)',
    badgeText: '#f0f9ff',
    badgeSubtext: '#7dd3fc'
  },
  gold: {
    id: 'gold',
    name: 'Warm Gold',
    spaceBg: '#07060b',
    oceanDeep: '#0d101b',
    oceanShallow: '#161b2e',
    landBase: '#1d1c26',
    landLit: '#2a2632',
    coastline: '#8f6f3e',
    borderLine: '#5c4930',
    graticule: '#262334',
    atmosphereRim: '#f59e0b',
    accentPrimary: '#ffc861',
    accentSecondary: '#fde68a',
    accentGlow: 'rgba(255, 200, 97, 0.55)',
    trailPast: '#9a7132',
    countryHighlightFill: '#fbbf24',
    countryHighlightBorder: '#fde68a',
    badgeBg: 'rgba(14, 11, 18, 0.86)',
    badgeBorder: 'rgba(255, 200, 97, 0.52)',
    badgeText: '#fffbeb',
    badgeSubtext: '#fcd34d'
  }
};
