import type { CameraFrameState } from '../camera/flyToCamera';
import type { GlobeSceneController } from '../globe/globeScene';
import { THEME_PALETTES } from '../globe/themePalettes';
import { clamp, latLonToVec3 } from '../geo/spherical';
import type { ColorTheme, LabelMode, ProcessedRoute } from '../types';
import { getCachedFlagImage } from './flagCache';

export interface HudRenderOptions {
  colorTheme: ColorTheme;
  labelMode: LabelMode;
  durationSec: number;
  timeSec: number;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawVectorFlag(
  ctx: CanvasRenderingContext2D,
  iso2: string,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const img = getCachedFlagImage(iso2);
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  if (img) {
    ctx.drawImage(img, x, y, w, h);
  } else {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(h * 0.45)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(iso2 || 'GL', x + w / 2, y + h / 2);
  }
  ctx.restore();

  // Crisp subtle inner edge stroke
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = Math.max(1, w * 0.025);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws the 2D HUD overlay directly onto a 9:16 canvas.
 *
 * STRICT PRIVACY: No dates, timestamps, years, or months are accepted or rendered here.
 */
export function renderHudOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  globe: GlobeSceneController,
  route: ProcessedRoute,
  camState: CameraFrameState,
  options: HudRenderOptions
): void {
  ctx.clearRect(0, 0, width, height);
  const palette = THEME_PALETTES[options.colorTheme];
  const s = width / 1080; // Scale relative to 1080x1920 master frame

  // 1. Subtle cinematic radial edge vignette
  const vig = ctx.createRadialGradient(
    width * 0.5,
    height * 0.48,
    width * 0.34,
    width * 0.5,
    height * 0.5,
    height * 0.65
  );
  vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vig.addColorStop(1, 'rgba(2, 5, 12, 0.42)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  if (route.stops.length === 0) return;

  // 2. Minimal Top Safe-Zone Route Status Pill (zero dates, only stop progress & route state)
  const activeStopIndex = camState.activeStop
    ? Math.max(
        0,
        route.stops.findIndex((st) => st.id === camState.activeStop!.id)
      )
    : 0;

  let headerText = '';
  if (camState.phase === 'intro') {
    headerText = `${route.stops.length} STOPS · ${route.countryCount} COUNTRIES`;
  } else if (camState.phase === 'flight' && camState.activeHop) {
    const fromLabel = camState.activeHop.from.city || camState.activeHop.from.country;
    const toLabel = camState.activeHop.to.city || camState.activeHop.to.country;
    headerText = `${fromLabel.toUpperCase()}  →  ${toLabel.toUpperCase()} · ${Math.round(
      camState.activeHop.distanceKm
    ).toLocaleString()} KM`;
  } else if (camState.activeStop) {
    headerText = `STOP ${String(activeStopIndex + 1).padStart(2, '0')} / ${String(
      route.stops.length
    ).padStart(2, '0')} · ${camState.activeStop.country.toUpperCase()}`;
  }

  if (headerText) {
    ctx.save();
    ctx.font = `600 ${Math.round(23 * s)}px Inter, system-ui, -apple-system, sans-serif`;
    const textW = ctx.measureText(headerText).width;
    const pillW = Math.min(width * 0.86, textW + 64 * s);
    const pillH = 54 * s;
    const pillX = (width - pillW) * 0.5;
    const pillY = 92 * s;

    roundRectPath(ctx, pillX, pillY, pillW, pillH, 27 * s);
    ctx.fillStyle = palette.badgeBg;
    ctx.fill();
    ctx.strokeStyle = palette.badgeBorder;
    ctx.lineWidth = Math.max(1, 1.8 * s);
    ctx.stroke();

    // Accent status dot
    ctx.beginPath();
    ctx.arc(pillX + 26 * s, pillY + pillH * 0.5, 5.5 * s, 0, Math.PI * 2);
    ctx.fillStyle = palette.accentPrimary;
    ctx.fill();

    ctx.fillStyle = palette.badgeText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(headerText, width * 0.5 + 8 * s, pillY + pillH * 0.5 + 1 * s, pillW - 56 * s);
    ctx.restore();
  }

  // 3. Arrival Pin & Floating Destination Badge (Flag + Name / Flag Only / Name Only)
  if (camState.activeStop && camState.arrivalReveal > 0.02) {
    const stop = camState.activeStop;
    const worldPt = latLonToVec3(stop.lat, stop.lon, 1.004);
    const proj = globe.projectSurfacePointToNdc(worldPt);

    if (proj.visible) {
      const reveal = clamp(camState.arrivalReveal, 0, 1);
      const pinX = proj.x * width;
      const pinY = proj.y * height;

      const primaryTitle = stop.city || stop.country;
      const secondaryTitle =
        stop.city && stop.city.toLowerCase() !== stop.country.toLowerCase() ? stop.country : '';

      ctx.save();
      ctx.globalAlpha = reveal;

      // Subtle anchor crosshair ring around projected pin
      ctx.beginPath();
      ctx.arc(pinX, pinY, 13 * s, 0, Math.PI * 2);
      ctx.strokeStyle = palette.accentPrimary;
      ctx.lineWidth = Math.max(1.2, 2.2 * s);
      ctx.stroke();

      const slideOffset = (1 - reveal) * 26 * s;

      if (options.labelMode === 'flag_only') {
        const flagW = 108 * s;
        const flagH = 76 * s;
        const pad = 16 * s;
        const cardW = flagW + pad * 2;
        const cardH = flagH + pad * 2;

        const cardX = clamp(pinX - cardW * 0.5, 48 * s, width - cardW - 48 * s);
        const preferAbove = pinY > height * 0.32;
        const anchorY = preferAbove ? pinY - 68 * s - cardH : pinY + 68 * s;
        const cardY = clamp(anchorY + slideOffset, 175 * s, height - cardH - 180 * s);

        // Leader stem from pin to card
        const stemEndY = preferAbove ? cardY + cardH : cardY;
        ctx.beginPath();
        ctx.moveTo(pinX, pinY);
        ctx.lineTo(clamp(pinX, cardX + 20 * s, cardX + cardW - 20 * s), stemEndY);
        ctx.strokeStyle = palette.accentPrimary;
        ctx.lineWidth = Math.max(1.2, 2.2 * s);
        ctx.stroke();

        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 24 * s;
        ctx.shadowOffsetY = 8 * s;
        roundRectPath(ctx, cardX, cardY, cardW, cardH, 22 * s);
        ctx.fillStyle = palette.badgeBg;
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = palette.badgeBorder;
        ctx.lineWidth = Math.max(1.2, 2.2 * s);
        ctx.stroke();

        drawVectorFlag(ctx, stop.countryIso2, cardX + pad, cardY + pad, flagW, flagH, 10 * s);
      } else {
        const showFlag = options.labelMode === 'flag_name' && Boolean(stop.countryIso2);
        const titleFont = `800 ${Math.round(42 * s)}px Inter, system-ui, -apple-system, sans-serif`;
        const subFont = `600 ${Math.round(24 * s)}px Inter, system-ui, -apple-system, sans-serif`;

        ctx.font = titleFont;
        const titleWidth = ctx.measureText(primaryTitle).width;
        ctx.font = subFont;
        const subWidth = secondaryTitle ? ctx.measureText(secondaryTitle.toUpperCase()).width : 0;

        const textBlockW = Math.max(titleWidth, subWidth);
        const flagW = showFlag ? 76 * s : 0;
        const flagH = showFlag ? 54 * s : 0;
        const flagGap = showFlag ? 22 * s : 0;
        const padX = 30 * s;
        const padY = 22 * s;

        const cardW = Math.min(width * 0.84, padX * 2 + flagW + flagGap + textBlockW);
        const cardH = (secondaryTitle ? 114 : 88) * s;

        const cardX = clamp(pinX - cardW * 0.5, 48 * s, width - cardW - 48 * s);
        const preferAbove = pinY > height * 0.34;
        const rawCardY = preferAbove ? pinY - 68 * s - cardH : pinY + 68 * s;
        const cardY = clamp(rawCardY + slideOffset, 175 * s, height - cardH - 180 * s);

        // Leader stem connecting destination dot on globe to floating label card
        const stemX = clamp(pinX, cardX + 28 * s, cardX + cardW - 28 * s);
        const stemY = preferAbove ? cardY + cardH : cardY;
        ctx.beginPath();
        ctx.moveTo(pinX, pinY);
        ctx.lineTo(stemX, stemY);
        ctx.strokeStyle = palette.accentPrimary;
        ctx.lineWidth = Math.max(1.2, 2.2 * s);
        ctx.stroke();

        // Card container
        ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
        ctx.shadowBlur = 28 * s;
        ctx.shadowOffsetY = 10 * s;
        roundRectPath(ctx, cardX, cardY, cardW, cardH, 24 * s);
        ctx.fillStyle = palette.badgeBg;
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = palette.badgeBorder;
        ctx.lineWidth = Math.max(1.2, 2.2 * s);
        ctx.stroke();

        let textStartX = cardX + padX;
        if (showFlag) {
          const fy = cardY + (cardH - flagH) * 0.5;
          drawVectorFlag(ctx, stop.countryIso2, textStartX, fy, flagW, flagH, 8 * s);
          textStartX += flagW + flagGap;
        }

        const maxTextW = cardX + cardW - padX - textStartX;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        if (secondaryTitle) {
          ctx.font = titleFont;
          ctx.fillStyle = palette.badgeText;
          ctx.fillText(primaryTitle, textStartX, cardY + padY + 20 * s, maxTextW);

          ctx.font = subFont;
          ctx.fillStyle = palette.badgeSubtext;
          ctx.fillText(secondaryTitle.toUpperCase(), textStartX, cardY + cardH - padY - 14 * s, maxTextW);
        } else {
          ctx.font = titleFont;
          ctx.fillStyle = palette.badgeText;
          ctx.fillText(primaryTitle, textStartX, cardY + cardH * 0.5 + 1 * s, maxTextW);
        }
      }

      ctx.restore();
    }
  }

  // 4. Minimal Bottom Safe-Zone Progress Bar (duration progress only, zero timestamps)
  const barW = width * 0.58;
  const barH = 5 * s;
  const barX = (width - barW) * 0.5;
  const barY = height - 88 * s;
  const progress = clamp(options.timeSec / Math.max(0.01, options.durationSec), 0, 1);

  ctx.save();
  roundRectPath(ctx, barX, barY, barW, barH, 3 * s);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();

  roundRectPath(ctx, barX, barY, Math.max(barH, barW * progress), barH, 3 * s);
  ctx.fillStyle = palette.accentPrimary;
  ctx.fill();
  ctx.restore();
}
