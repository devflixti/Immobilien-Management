export interface TwinMarker {
  id: string;
  label: string;
  icon?: string;
  floor?: number | null;
  area?: string | null;
  severity?: 'normal' | 'high' | 'emergency';
  count?: number;
}
export interface SunInfo {
  sunrise: number | null;
  sunset: number | null;
  noon: number;
  maxAltitude: number;
  dayLength: number;
  polar: 'day' | 'night' | null;
  azimuth: number;
  altitude: number;
  levels: number;
  footprintArea: number;
  hasOsmBuilding: boolean;
}
export interface Twin {
  setTime(isoDate: string, minutes: number): { azimuth: number; altitude: number };
  setMarkers(list: TwinMarker[]): void;
  setSunPath(visible: boolean): void;
  info(isoDate?: string): SunInfo;
  resetView(): void;
  topView(): void;
  dispose(): void;
  location: { lat: number; lon: number; timezone: string };
}
export function createTwin(
  container: HTMLElement,
  opts: {
    context: unknown | null;
    building: { name: string; lat?: number | null; lon?: number | null; floorsAboveGround?: number | null };
    markers?: TwinMarker[];
    onMarkerClick?: (id: string) => void;
  },
): Twin;
export const STOREY: number;
export function keyDates(year: number | string): Array<{ id: string; label: string; short: string; date: string; hint: string }>;
export function formatClock(minutes: number): string;
export function sunTimes(location: { lat: number; lon: number; timezone: string }, isoDate: string): Omit<SunInfo, 'azimuth' | 'altitude' | 'levels' | 'footprintArea' | 'hasOsmBuilding'>;
export function compassLabel(deg: number): string;
