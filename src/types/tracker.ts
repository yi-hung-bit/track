export interface RoiBox {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export interface CalibrationPoint {
  x: number;
  y: number;
}

export interface CalibrationConfig {
  scaleCm: number;
  pixelsPerCm: number;
  p1: CalibrationPoint | null;
  p2: CalibrationPoint | null;
}

export interface TrackPoint {
  frame: number;
  timeS: number;
  yPx: number;
  yCm: number;
  confidence: number;
}

export interface AnalysisMetrics {
  sampleCount: number;
  peakAmplitudeCm: number;
  equilibriumYPx: number;
  estimatedFreqHz: number | null;
}
