import type { AnalysisMetrics, RoiBox, TrackPoint } from '../types/tracker';

function medianOfSorted(arr: Float32Array): number {
  const len = arr.length;
  if (len === 0) return 0;
  const sorted = Float32Array.from(arr).sort();
  const mid = Math.floor(len / 2);
  return len % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(arr: Float32Array, p: number): number {
  if (arr.length === 0) return 0;
  const sorted = Float32Array.from(arr).sort();
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

/**
 * Computes sub-pixel vertical position (yPx) of the dark horizontal ruler
 * inside the specified ROI strip using horizontal-median luminance + weighted darkness centroid.
 */
export function detectRulerYInImageData(
  imageData: ImageData,
  roi: RoiBox,
  prevY: number | null
): { yPx: number | null; confidence: number } {
  const width = imageData.width;
  const height = imageData.height;

  const x1 = Math.max(0, Math.min(width - 1, Math.round(roi.x1)));
  const x2 = Math.max(x1 + 1, Math.min(width, Math.round(roi.x2)));
  const y1 = Math.max(0, Math.min(height - 1, Math.round(roi.y1)));
  const y2 = Math.max(y1 + 1, Math.min(height, Math.round(roi.y2)));

  const roiW = x2 - x1;
  const roiH = y2 - y1;
  const data = imageData.data;

  const profile = new Float32Array(roiH);
  const rowBuf = new Float32Array(roiW);

  for (let row = 0; row < roiH; row++) {
    const py = y1 + row;
    const rowOffset = py * width;
    for (let col = 0; col < roiW; col++) {
      const idx = (rowOffset + x1 + col) * 4;
      // Standard Rec.709 grayscale luminance
      rowBuf[col] = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
    }
    profile[row] = medianOfSorted(rowBuf);
  }

  const bgLevel = percentile(profile, 85);
  const darkness = new Float32Array(roiH);
  for (let row = 0; row < roiH; row++) {
    const d = bgLevel - profile[row];
    darkness[row] = d > 0 ? d : 0;
  }

  // Apply temporal continuity window (±45px) if we have a valid previous position
  if (prevY !== null) {
    let windowMax = 0;
    for (let row = 0; row < roiH; row++) {
      const py = y1 + row;
      if (Math.abs(py - prevY) <= 45 && darkness[row] > windowMax) {
        windowMax = darkness[row];
      }
    }
    if (windowMax > 15) {
      for (let row = 0; row < roiH; row++) {
        const py = y1 + row;
        if (Math.abs(py - prevY) > 45) {
          darkness[row] = 0;
        }
      }
    }
  }

  let maxD = 0;
  for (let row = 0; row < roiH; row++) {
    if (darkness[row] > maxD) maxD = darkness[row];
  }

  if (maxD <= 10) {
    return { yPx: prevY, confidence: 0 };
  }

  const threshold = 0.55 * maxD;
  let weightedSum = 0;
  let weightTotal = 0;
  for (let row = 0; row < roiH; row++) {
    if (darkness[row] >= threshold) {
      const py = y1 + row;
      weightedSum += py * darkness[row];
      weightTotal += darkness[row];
    }
  }

  if (weightTotal <= 0) {
    return { yPx: prevY, confidence: 0 };
  }

  return {
    yPx: weightedSum / weightTotal,
    confidence: Math.min(1, maxD / 80),
  };
}

export function computeMetricsAndDisplacements(
  rawPoints: Array<{ frame: number; timeS: number; yPx: number; confidence: number }>,
  pixelsPerCm: number
): { points: TrackPoint[]; metrics: AnalysisMetrics } {
  if (rawPoints.length === 0) {
    return {
      points: [],
      metrics: {
        sampleCount: 0,
        peakAmplitudeCm: 0,
        equilibriumYPx: 0,
        estimatedFreqHz: null,
      },
    };
  }

  // Prefer rest window (2.0s - 4.0s) if present in tracked span, else first 15 valid samples or overall median
  const restSamples = rawPoints.filter((p) => p.timeS >= 2.0 && p.timeS <= 4.0 && !Number.isNaN(p.yPx));
  const baselinePool =
    restSamples.length >= 5
      ? restSamples.map((p) => p.yPx)
      : rawPoints.filter((p) => !Number.isNaN(p.yPx)).slice(0, 20).map((p) => p.yPx);

  const sortedBase = [...baselinePool].sort((a, b) => a - b);
  const equilibriumYPx =
    sortedBase.length > 0 ? sortedBase[Math.floor(sortedBase.length / 2)] : 0;

  const points: TrackPoint[] = rawPoints.map((p) => ({
    ...p,
    yCm: Number.isNaN(p.yPx) ? 0 : (equilibriumYPx - p.yPx) / pixelsPerCm,
  }));

  let peakAmplitudeCm = 0;
  for (const pt of points) {
    const absCm = Math.abs(pt.yCm);
    if (absCm > peakAmplitudeCm) peakAmplitudeCm = absCm;
  }

  // Estimate dominant oscillation frequency via upward zero-crossings where amplitude > 10% of peak
  let estimatedFreqHz: number | null = null;
  if (peakAmplitudeCm > 0.08 && points.length > 10) {
    const activeThreshold = Math.max(0.05, peakAmplitudeCm * 0.12);
    const activeCrossings: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      if (prev.yCm < 0 && curr.yCm >= 0 && Math.abs(curr.yCm - prev.yCm) > activeThreshold * 0.25) {
        const frac = -prev.yCm / (curr.yCm - prev.yCm);
        activeCrossings.push(prev.timeS + frac * (curr.timeS - prev.timeS));
      }
    }
    if (activeCrossings.length >= 3) {
      const periods: number[] = [];
      for (let i = 1; i < activeCrossings.length; i++) {
        const dt = activeCrossings[i] - activeCrossings[i - 1];
        if (dt > 0.04 && dt < 2.0) {
          periods.push(dt);
        }
      }
      if (periods.length >= 2) {
        periods.sort((a, b) => a - b);
        const medianPeriod = periods[Math.floor(periods.length / 2)];
        estimatedFreqHz = 1 / medianPeriod;
      }
    }
  }

  return {
    points,
    metrics: {
      sampleCount: points.length,
      peakAmplitudeCm,
      equilibriumYPx,
      estimatedFreqHz,
    },
  };
}

export function buildCsvContent(points: TrackPoint[]): string {
  const header = 'frame,time_s,y_px,y_cm,confidence\n';
  const rows = points
    .map(
      (p) =>
        `${p.frame},${p.timeS.toFixed(4)},${p.yPx.toFixed(2)},${p.yCm.toFixed(4)},${p.confidence.toFixed(3)}`
    )
    .join('\n');
  return '\uFEFF' + header + rows;
}
