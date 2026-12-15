"use client";

import React, { useRef, useState, useCallback, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { parseNmea, computeStats, fillMissingSpeed, type GpsPoint, type TrackStats, type SatelliteInfo, type Constellation } from "../lib/nmeaParser";
import { parseGpx } from "../lib/gpxParser";
import { parseKml, parseKmz } from "../lib/kmlParser";
import { exportToGpx } from "../lib/gpxExporter";
import { exportToKml } from "../lib/kmlExporter";
import { parseUbx, fixTypeLabel, antennaStatusLabel, type ParsedUbx } from "../lib/ubxParser";
import { downloadRinexObs, downloadRinexNav } from "../lib/rinexExporter";
import { formatDateTimeTz, formatTimeTz, type MarkerType, type MapLabels } from "../lib/mapUtils";
import { browserTimeZone, listTimeZones } from "../lib/timeFormat";
import { useTranslations, type Translations } from "../lib/i18n";

type FileFormat = "nmea" | "gpx" | "kml" | "kmz" | "ubx" | "unknown";

// Dynamically import the map to avoid SSR issues
const LeafletMapView = dynamic(() => import("./MapView"), { ssr: false });
const MapLibreView = dynamic(() => import("./MapLibreView"), { ssr: false });
const MachGLView = dynamic(() => import("./MachGLView"), { ssr: false });
type MapEngine = "leaflet" | "maplibre" | "machgl";

function formatDuration(seconds: number): string {
  if (seconds <= 0) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatDateTime(d?: Date, timeZone?: string): string {
  if (!d) return "—";
  return formatDateTimeTz(d, timeZone);
}

interface StatItemProps {
  label: string;
  value: string;
}

function StatItem({ label, value }: StatItemProps) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{value}</span>
    </div>
  );
}

function detectFormat(fileName: string, content: string): FileFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".gpx")) return "gpx";
  if (lower.endsWith(".kmz")) return "kmz";
  if (lower.endsWith(".kml")) return "kml";
  if (lower.endsWith(".nmea") || lower.endsWith(".nma") || lower.endsWith(".log") || lower.endsWith(".txt")) return "nmea";
  // Content-based detection: check for specific root elements
  const trimmed = content.trimStart();
  if (trimmed.includes("<gpx")) return "gpx";
  if (trimmed.includes("<kml")) return "kml";
  if (trimmed.startsWith("$")) return "nmea";
  return "unknown";
}

const verticalSliderStyle: React.CSSProperties = {
  writingMode: "vertical-lr",
  direction: "rtl",
  height: "80px",
};

export default function NmeaViewer() {
  const { t, language, setLanguage } = useTranslations();
  const [points, setPoints] = useState<GpsPoint[]>([]);
  const [stats, setStats] = useState<TrackStats | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [fileFormat, setFileFormat] = useState<FileFormat>("unknown");
  const [errors, setErrors] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isPanelOpen, setIsPanelOpen] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"stats" | "chart" | "satellite" | "raw">("stats");
  const [rawSentences, setRawSentences] = useState<string[]>([]);
  const [lastSatellites, setLastSatellites] = useState<SatelliteInfo[]>([]);
  const [colorBySpeed, setColorBySpeed] = useState(false);
  const [markerType, setMarkerType] = useState<MarkerType>("circle");
  const [satelliteHistory, setSatelliteHistory] = useState<SatelliteInfo[][]>([]);
  const [seekIndex, setSeekIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(10);
  const [centerOnMarker, setCenterOnMarker] = useState(false);
  const [headingUp, setHeadingUp] = useState(false);
  const [mapEngine, setMapEngine] = useState<MapEngine>("leaflet");
  // "auto" = the browser's local time zone (the default); otherwise an IANA zone name.
  const [displayTimeZone, setDisplayTimeZone] = useState<string>("auto");
  const effectiveTimeZone = displayTimeZone === "auto" ? undefined : displayTimeZone;
  const playTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playIndexRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // UBX-specific state
  const [ubxData, setUbxData] = useState<ParsedUbx | null>(null);

  const processFile = useCallback((file: File) => {
    setIsLoading(true);
    setFileName(file.name);

    const lower = file.name.toLowerCase();

    // KMZ and UBX are binary — read as ArrayBuffer
    if (lower.endsWith(".kmz") || lower.endsWith(".ubx") || lower.endsWith(".bin")) {
      const reader = new FileReader();
      reader.onload = async (e) => {
        const buffer = e.target?.result as ArrayBuffer;

        // Detect UBX by magic bytes (0xB5 0x62) or extension
        const isUbx =
          lower.endsWith(".ubx") ||
          (lower.endsWith(".bin") &&
            buffer.byteLength >= 2 &&
            new Uint8Array(buffer)[0] === 0xb5 &&
            new Uint8Array(buffer)[1] === 0x62);

        if (isUbx) {
          setFileFormat("ubx");
          const result = parseUbx(buffer);
          const filledPts = fillMissingSpeed(result.points);
          setPoints(filledPts);
          setStats(computeStats(filledPts));
          setErrors(result.errors);
          setRawSentences([]);
          setLastSatellites(result.lastSatellites);
          setSatelliteHistory(result.satelliteHistory);
          setUbxData(result);
          setSeekIndex(0);
          setIsPlaying(false);
          setIsLoading(false);
          if (result.points.length > 0) {
            setIsPanelOpen(true);
            setActiveTab("stats");
          }
        } else {
          setFileFormat("kmz");
          const result = await parseKmz(buffer);
          const filledPts = fillMissingSpeed(result.points);
          setPoints(filledPts);
          setStats(computeStats(filledPts));
          setErrors(result.errors);
          setRawSentences([]);
          setLastSatellites([]);
          setSatelliteHistory([]);
          setUbxData(null);
          setSeekIndex(0);
          setIsPlaying(false);
          setIsLoading(false);
          if (result.points.length > 0) {
            setIsPanelOpen(true);
            setActiveTab("stats");
          }
        }
      };
      reader.onerror = () => {
        setErrors([t.fileReadError]);
        setIsLoading(false);
      };
      reader.readAsArrayBuffer(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target?.result as string;

      // Also detect UBX from content magic if extension is ambiguous
      if (
        content.length >= 2 &&
        content.charCodeAt(0) === 0xb5 &&
        content.charCodeAt(1) === 0x62
      ) {
        // Re-read as binary
        const binReader = new FileReader();
        binReader.onload = (e2) => {
          const buf = e2.target?.result as ArrayBuffer;
          setFileFormat("ubx");
          const result = parseUbx(buf);
          const filledPts = fillMissingSpeed(result.points);
          setPoints(filledPts);
          setStats(computeStats(filledPts));
          setErrors(result.errors);
          setRawSentences([]);
          setLastSatellites(result.lastSatellites);
          setSatelliteHistory(result.satelliteHistory);
          setUbxData(result);
          setSeekIndex(0);
          setIsPlaying(false);
          setIsLoading(false);
          if (result.points.length > 0) {
            setIsPanelOpen(true);
            setActiveTab("stats");
          }
        };
        binReader.onerror = () => {
          setErrors([t.fileReadError]);
          setIsLoading(false);
        };
        binReader.readAsArrayBuffer(file);
        return;
      }

      const fmt = detectFormat(file.name, content);
      setFileFormat(fmt);

      let pts: GpsPoint[] = [];
      let errs: string[] = [];
      let raw: string[] = [];
      let sats: SatelliteInfo[] = [];
      let satHistory: SatelliteInfo[][] = [];

      if (fmt === "gpx") {
        const result = parseGpx(content);
        pts = result.points;
        errs = result.errors;
      } else if (fmt === "kml") {
        const result = parseKml(content);
        pts = result.points;
        errs = result.errors;
      } else {
        // Default to NMEA (including "unknown")
        const result = parseNmea(content);
        pts = result.points;
        errs = result.errors;
        raw = result.rawSentences;
        sats = result.lastSatellites;
        satHistory = result.satelliteHistory;
      }

      const filledPts = fillMissingSpeed(pts);
      setPoints(filledPts);
      setStats(computeStats(filledPts));
      setErrors(errs);
      setRawSentences(raw);
      setLastSatellites(sats);
      setSatelliteHistory(satHistory);
      setUbxData(null);
      setSeekIndex(0);
      setIsPlaying(false);
      setIsLoading(false);
      if (pts.length > 0) {
        setIsPanelOpen(true);
        setActiveTab("stats");
      }
    };
    reader.onerror = () => {
      setErrors([t.fileReadError]);
      setIsLoading(false);
    };
    reader.readAsText(file, "utf-8");
  }, [t]);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) processFile(file);
    },
    [processFile]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) processFile(file);
    },
    [processFile]
  );

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragging(false);
  }, []);

  const handleClear = useCallback(() => {
    setPoints([]);
    setStats(null);
    setFileName("");
    setFileFormat("unknown");
    setErrors([]);
    setRawSentences([]);
    setLastSatellites([]);
    setSatelliteHistory([]);
    setUbxData(null);
    setSeekIndex(0);
    setIsPlaying(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  const handlePlayPause = useCallback(() => {
    if (points.length === 0) return;
    if (!isPlaying && seekIndex >= points.length - 1) {
      setSeekIndex(0);
    }
    setIsPlaying((v) => !v);
  }, [isPlaying, seekIndex, points.length]);

  // Play timer — advances seekIndex based on timestamps (or fixed rate)
  useEffect(() => {
    if (!isPlaying || points.length === 0) {
      if (playTimerRef.current) {
        clearTimeout(playTimerRef.current);
        playTimerRef.current = null;
      }
      return;
    }

    playIndexRef.current = seekIndex;

    const tick = () => {
      const currentIdx = playIndexRef.current;
      if (currentIdx >= points.length - 1) {
        setIsPlaying(false);
        return;
      }
      const nextIdx = currentIdx + 1;
      playIndexRef.current = nextIdx;
      setSeekIndex(nextIdx);

      const curr = points[currentIdx];
      const next = points[nextIdx];
      let delay = 500 / playSpeed;
      if (curr.timestamp && next.timestamp) {
        const diff = next.timestamp.getTime() - curr.timestamp.getTime();
        delay = Math.max(16, diff / playSpeed);
      }
      playTimerRef.current = setTimeout(tick, delay);
    };

    const curr = points[playIndexRef.current];
    const next = points[Math.min(playIndexRef.current + 1, points.length - 1)];
    let initialDelay = 500 / playSpeed;
    if (curr?.timestamp && next?.timestamp) {
      const diff = next.timestamp.getTime() - curr.timestamp.getTime();
      initialDelay = Math.max(16, diff / playSpeed);
    }
    playTimerRef.current = setTimeout(tick, initialDelay);

    return () => {
      if (playTimerRef.current) {
        clearTimeout(playTimerRef.current);
        playTimerRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, playSpeed, points]);

  const mapLabels: MapLabels = useMemo(() => ({
    speed: t.mapSpeed,
    altitude: t.mapAltitude,
    satellites: t.mapSatellites,
    startMarker: t.mapStartMarker,
    endMarker: t.mapEndMarker,
  }), [t]);
  const MapView = mapEngine === "leaflet" ? LeafletMapView
    : mapEngine === "maplibre" ? MapLibreView : MachGLView;

  return (
    <div className={`relative w-full h-screen overflow-hidden${points.length > 0 ? " seekbar-visible" : ""}`}>
      {/* Full-screen map */}
      <MapView
        key={mapEngine}
        points={points}
        colorBySpeed={colorBySpeed}
        seekPoint={points.length > 0 ? (points[seekIndex] ?? null) : null}
        seekIndex={seekIndex}
        markerType={markerType}
        centerOnMarker={centerOnMarker}
        headingUp={headingUp}
        mapLabels={mapLabels}
        uiLabels={t}
        timeZone={effectiveTimeZone}
      />

      {/* Top-right controls */}
      <div className="absolute top-4 right-4 z-[1000] flex flex-col items-end gap-2">
        <div role="group" aria-label={t.mapEngineTitle}
          className="flex items-center gap-1 rounded-full bg-white/95 dark:bg-gray-800/95 p-1 shadow-md">
          {(["leaflet", "maplibre", "machgl"] as const).map((engine) => (
            <button key={engine} onClick={() => setMapEngine(engine)}
              aria-pressed={mapEngine === engine}
              className={`rounded-full px-3 py-1 text-xs font-medium ${
                mapEngine === engine ? "bg-blue-600 text-white" : "text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              }`}>
              {engine === "leaflet" ? "Leaflet" : engine === "maplibre" ? "MapLibre" : "MachGL"}
            </button>
          ))}
        </div>
      </div>

      {/* Panel toggle: top-left of the map area while the panel is open,
          top-left of the whole view once it is closed. On narrow screens
          the open panel leaves no room beside it (the toggle would cover
          the engine switcher or leave the viewport entirely), so there it
          drops below the switcher at the top-right instead. */}
      <button
        onClick={() => setIsPanelOpen((v) => !v)}
        className={`absolute top-4 z-[1000] bg-white dark:bg-gray-800 shadow-md rounded-full w-10 h-10 flex items-center justify-center text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors ${isPanelOpen ? "left-[21rem] max-[640px]:left-auto max-[640px]:right-4 max-[640px]:top-[4.25rem]" : "left-4"}`}
        title={isPanelOpen ? t.closePanel : t.openPanel}
      >
        {isPanelOpen ? "✕" : "☰"}
      </button>

      {/* Side panel */}
      {isPanelOpen && (
        <div className="absolute top-0 left-0 bottom-0 z-[999] w-80 bg-white dark:bg-gray-900 shadow-xl flex flex-col overflow-hidden">
          {/* Header */}
          <div className="bg-blue-600 text-white px-4 py-3 flex-shrink-0 flex items-start justify-between">
            <div>
              <h1 className="text-lg font-bold">🗺 GPS Log Viewer</h1>
              <p className="text-xs text-blue-200">{t.appSubtitle}</p>
            </div>
            <button
              onClick={() => setLanguage(language === "ja" ? "en" : "ja")}
              className="mt-0.5 text-xs bg-white/20 hover:bg-white/30 text-white rounded px-2 py-1 flex-shrink-0 transition-colors"
              title={t.languageToggle}
            >
              {t.languageToggle}
            </button>
          </div>

          {/* File upload area */}
          <div className="p-3 border-b border-gray-200 dark:border-gray-700 flex-shrink-0">
            <div
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors ${
                isDragging
                  ? "border-blue-400 bg-blue-50 dark:bg-blue-900/20"
                  : "border-gray-300 dark:border-gray-600 hover:border-blue-400 dark:hover:border-blue-500"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".nmea,.txt,.log,.nma,.gpx,.kml,.kmz,.ubx,.bin"
                onChange={handleFileChange}
                className="hidden"
              />
              {isLoading ? (
                <p className="text-sm text-blue-600 dark:text-blue-400">{t.loading}</p>
              ) : fileName ? (
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">📄 {fileName}</p>
                  <p className="text-xs text-blue-500 mt-1">{t.selectAnotherFile}</p>
                </div>
              ) : (
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-300">
                    {t.dropFileHere}
                  </p>
                  <p className="text-xs text-gray-400 mt-1">{t.orClickToSelect}</p>
                  <p className="text-xs text-gray-400">{t.supportedFormats}</p>
                </div>
              )}
            </div>
            {fileName && (
              <div className="mt-2 flex flex-col gap-1">
                <div className="flex gap-2">
                  <button
                    onClick={handleClear}
                    className="flex-1 text-xs text-red-500 hover:text-red-700 dark:hover:text-red-400"
                  >
                    {t.clearButton}
                  </button>
                </div>
                {((points.length > 0 && (fileFormat === "nmea" || fileFormat === "gpx" || fileFormat === "kml" || fileFormat === "kmz" || fileFormat === "ubx")) ||
                  (fileFormat === "ubx" && ubxData && ubxData.rawObservations.length > 0)) && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {points.length > 0 && (fileFormat === "nmea" || fileFormat === "kml" || fileFormat === "kmz" || fileFormat === "ubx") && (
                      <button
                        onClick={() => exportToGpx(points, fileName.replace(/\.[^.]+$/, "") + ".gpx")}
                        className="flex-1 text-xs text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200 font-medium border border-blue-300 dark:border-blue-700 rounded px-2 py-1"
                      >
                        {t.exportToGpx}
                      </button>
                    )}
                    {points.length > 0 && (fileFormat === "nmea" || fileFormat === "gpx" || fileFormat === "kmz" || fileFormat === "ubx") && (
                      <button
                        onClick={() => exportToKml(points, fileName.replace(/\.[^.]+$/, "") + ".kml")}
                        className="flex-1 text-xs text-green-600 hover:text-green-800 dark:text-green-400 dark:hover:text-green-200 font-medium border border-green-300 dark:border-green-700 rounded px-2 py-1"
                      >
                        {t.exportToKml}
                      </button>
                    )}
                    {fileFormat === "ubx" && ubxData && ubxData.rawObservations.length > 0 && (
                      <>
                        <button
                          onClick={() => downloadRinexObs(ubxData.rawObservations, fileName.replace(/\.[^.]+$/, ""))}
                          className="flex-1 text-xs text-purple-600 hover:text-purple-800 dark:text-purple-400 dark:hover:text-purple-200 font-medium border border-purple-300 dark:border-purple-700 rounded px-2 py-1"
                        >
                          {t.exportToRinexObs}
                        </button>
                        <button
                          onClick={() => downloadRinexNav(ubxData.navMessages, fileName.replace(/\.[^.]+$/, ""))}
                          className="flex-1 text-xs text-purple-600 hover:text-purple-800 dark:text-purple-400 dark:hover:text-purple-200 font-medium border border-purple-300 dark:border-purple-700 rounded px-2 py-1"
                        >
                          {t.exportToRinexNav}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Errors */}
          {errors.length > 0 && (
            <div className="mx-3 my-2 p-2 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-300 dark:border-yellow-700 rounded text-xs text-yellow-800 dark:text-yellow-300 flex-shrink-0 max-h-20 overflow-y-auto">
              ⚠ {errors.slice(0, 5).join(" | ")}
              {errors.length > 5 && ` … ${t.errorsMore(errors.length - 5)}`}
            </div>
          )}

          {/* No points warning */}
          {!isLoading &&
            fileName &&
            points.length === 0 &&
            errors.length === 0 &&
            !(fileFormat === "ubx" && ubxData && Object.keys(ubxData.messageCounts).length > 0) && (
            <div className="mx-3 my-2 p-2 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 rounded text-xs text-red-700 dark:text-red-300 flex-shrink-0">
              {t.noGpsCoordinates}
            </div>
          )}

          {/* Tabs */}
          {(points.length > 0 || (fileFormat === "ubx" && ubxData !== null)) && (
            <>
              <div className="flex border-b border-gray-200 dark:border-gray-700 flex-shrink-0">
                {(["stats", "chart", "satellite", "raw"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`flex-1 py-2 text-xs font-medium transition-colors ${
                      activeTab === tab
                        ? "text-blue-600 border-b-2 border-blue-600 dark:text-blue-400 dark:border-blue-400"
                        : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                    }`}
                  >
                    {tab === "stats" ? t.tabStats : tab === "chart" ? t.tabChart : tab === "satellite" ? t.tabSatellite : t.tabRaw}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto">
                {activeTab === "stats" && stats && (
                  <StatsPanel stats={stats} points={points} colorBySpeed={colorBySpeed} setColorBySpeed={setColorBySpeed} t={t} ubxData={ubxData} displayTimeZone={displayTimeZone} onDisplayTimeZoneChange={setDisplayTimeZone} timeZone={effectiveTimeZone} />
                )}
                {activeTab === "chart" && (
                  <ChartPanel points={points} seekIndex={seekIndex} t={t} timeZone={effectiveTimeZone} />
                )}
                {activeTab === "satellite" && (
                  <SatellitePanel
                    satellites={lastSatellites}
                    fileFormat={fileFormat}
                    seekIndex={seekIndex}
                    satelliteHistory={satelliteHistory}
                    t={t}
                  />
                )}
                {activeTab === "raw" && (
                  <RawPanel sentences={rawSentences} fileFormat={fileFormat} ubxData={ubxData} t={t} />
                )}
              </div>
            </>
          )}

          {/* Footer */}
          <div className="p-2 border-t border-gray-200 dark:border-gray-700 text-center text-xs text-gray-400 flex-shrink-0">
            © 2026 <a href="https://github.com/cyrus07424" target="_blank" className="underline">cyrus</a>
          </div>
        </div>
      )}

      {/* Global Seekbar */}
      {points.length > 0 && (
        <div className={`absolute bottom-0 right-0 z-[1000] bg-white/95 dark:bg-gray-900/95 backdrop-blur-sm border-t border-gray-200 dark:border-gray-700 px-3 py-2 flex items-center gap-2 select-none${isPanelOpen ? " left-80" : " left-0"}`}>
          {/* Play / Pause */}
          <button
            onClick={handlePlayPause}
            className="w-8 h-8 flex-shrink-0 flex items-center justify-center bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-full shadow text-sm"
            title={isPlaying ? t.pause : t.play}
            aria-label={isPlaying ? t.pause : t.play}
          >
            {isPlaying ? "⏸" : "▶"}
          </button>

          {/* Speed control — preset select + vertical slider popup on hover */}
          <div className="group/speed flex-shrink-0 relative">
            {/* Vertical slider popup */}
            <div
              className="absolute bottom-full left-1/2 -translate-x-1/2
                flex flex-col items-center
                bg-white/95 dark:bg-gray-900/95 backdrop-blur-sm
                border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg
                px-2 pt-2 pb-2 gap-1 z-10
                pointer-events-none opacity-0
                group-hover/speed:pointer-events-auto group-hover/speed:opacity-100
                transition-opacity duration-150"
            >
              <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 min-w-[28px] text-center">
                {playSpeed}x
              </span>
              <input
                type="range"
                min={1}
                max={1000}
                step={1}
                value={Math.min(playSpeed, 1000)}
                onChange={(e) => setPlaySpeed(Number(e.target.value))}
                style={verticalSliderStyle}
                className="w-4 accent-blue-600 cursor-pointer"
                aria-label={t.speedSliderLabel}
              />
              <span className="text-[10px] text-gray-400">1x</span>
            </div>

            {/* Preset select — always visible */}
            <select
              value={playSpeed}
              onChange={(e) => setPlaySpeed(Number(e.target.value))}
              className="text-xs bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded px-1 py-0.5 dark:text-gray-200"
              title={t.speedPresetTitle}
            >
              {![1, 2, 5, 10, 30, 60, 100, 300, 1000].includes(playSpeed) && (
                <option value={playSpeed}>{playSpeed}x</option>
              )}
              {[1, 2, 5, 10, 30, 60, 100, 300, 1000].map((s) => (
                <option key={s} value={s}>{s}x</option>
              ))}
            </select>
          </div>

          {/* Marker type toggle */}
          <button
            onClick={() => setMarkerType((v) => v === "circle" ? "arrow" : "circle")}
            className="flex-shrink-0 w-8 h-8 flex items-center justify-center bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded shadow-sm text-base hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title={markerType === "circle" ? t.switchToArrow : t.switchToCircle}
            aria-label={markerType === "circle" ? t.switchToArrow : t.switchToCircle}
          >
            {markerType === "circle" ? "⬤" : "▲"}
          </button>

          {/* Center-on-marker toggle */}
          <button
            onClick={() => setCenterOnMarker((v) => !v)}
            className={`flex-shrink-0 w-8 h-8 flex items-center justify-center rounded shadow-sm text-base transition-colors ${
              centerOnMarker
                ? "bg-blue-600 hover:bg-blue-700 text-white border border-blue-600"
                : "bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
            }`}
            title={centerOnMarker ? t.centerOnMarkerOnTitle : t.centerOnMarkerOffTitle}
            aria-label={centerOnMarker ? t.centerOnMarkerOnLabel : t.centerOnMarkerOffLabel}
            aria-pressed={centerOnMarker}
          >
            ⊕
          </button>

          {/* Heading-up / North-up toggle */}
          <button
            onClick={() => setHeadingUp((v) => !v)}
            className={`flex-shrink-0 w-8 h-8 flex items-center justify-center rounded shadow-sm text-base transition-colors ${
              headingUp
                ? "bg-blue-600 hover:bg-blue-700 text-white border border-blue-600"
                : "bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
            }`}
            title={headingUp ? t.headingUpOnTitle : t.headingUpOffTitle}
            aria-label={headingUp ? t.headingUpOnLabel : t.headingUpOffLabel}
            aria-pressed={headingUp}
          >
            🧭
          </button>

          {/* Seekbar slider */}
          <input
            type="range"
            min={0}
            max={points.length - 1}
            value={seekIndex}
            onChange={(e) => {
              setSeekIndex(Number(e.target.value));
              setIsPlaying(false);
            }}
            className="flex-1 h-2 accent-blue-600 cursor-pointer"
            aria-label={t.playbackPositionLabel}
          />

          {/* Position info */}
          <div className="flex-shrink-0 text-right leading-tight min-w-[90px]">
            <div className="text-xs font-medium text-gray-700 dark:text-gray-200">
              {seekIndex + 1} / {points.length}
            </div>
            {points[seekIndex]?.timestamp ? (
              <div className="text-[10px] text-gray-400">
                {formatTimeTz(points[seekIndex].timestamp, effectiveTimeZone)}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function StatsPanel({
  stats,
  points,
  colorBySpeed,
  setColorBySpeed,
  t,
  ubxData,
  displayTimeZone,
  onDisplayTimeZoneChange,
  timeZone,
}: {
  stats: TrackStats;
  points: GpsPoint[];
  colorBySpeed: boolean;
  setColorBySpeed: (v: boolean) => void;
  t: Translations;
  ubxData: ParsedUbx | null;
  displayTimeZone: string;
  onDisplayTimeZoneChange: (v: string) => void;
  timeZone?: string;
}) {
  const timeZoneOptions = useMemo(() => listTimeZones(), []);
  const hasSpeeds = points.some((p) => p.speed !== undefined);
  const hasAlt = points.some((p) => p.altitude !== undefined);
  // UBX-specific derived values from the last point
  const lastPt = points[points.length - 1];
  const lastFixType = lastPt?.fixType;
  const lastHAcc = lastPt?.hAcc;
  const lastVAcc = lastPt?.vAcc;
  const lastPDOP = lastPt?.pDOP;
  const lastVDOP = lastPt?.vDOP;
  const lastHDOP = lastPt?.hDOP;
  const lastAntenna = lastPt?.antennaStatus;

  return (
    <div className="p-3 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <StatItem label={t.pointCount} value={`${stats.pointCount.toLocaleString()} pt`} />
        <StatItem
          label={t.totalDistance}
          value={
            stats.totalDistanceKm >= 1
              ? `${stats.totalDistanceKm.toFixed(2)} km`
              : `${(stats.totalDistanceKm * 1000).toFixed(0)} m`
          }
        />
        <StatItem label={t.startTime} value={formatDateTime(stats.startTime, timeZone)} />
        <StatItem label={t.endTime} value={formatDateTime(stats.endTime, timeZone)} />
        <StatItem label={t.duration} value={formatDuration(stats.durationSeconds)} />
        {hasSpeeds && (
          <>
            <StatItem label={t.maxSpeed} value={`${stats.maxSpeedKmh.toFixed(1)} km/h`} />
            <StatItem label={t.avgSpeed} value={`${stats.avgSpeedKmh.toFixed(1)} km/h`} />
          </>
        )}
        {hasAlt && (
          <>
            <StatItem label={t.maxAltitude} value={`${stats.maxAltitude.toFixed(1)} m`} />
            <StatItem label={t.minAltitude} value={`${stats.minAltitude.toFixed(1)} m`} />
            <StatItem
              label={t.altitudeDiff}
              value={`${(stats.maxAltitude - stats.minAltitude).toFixed(1)} m`}
            />
          </>
        )}
      </div>

      {/* Position accuracy statistics */}
      {stats.cep50 !== undefined && stats.drms2 !== undefined && (
        <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-2">{t.positionAccuracyTitle}</p>
          <div className="grid grid-cols-2 gap-3">
            <StatItem label="CEP 50%" value={`${stats.cep50.toFixed(2)} m`} />
            <StatItem label="2drms" value={`${stats.drms2.toFixed(2)} m`} />
            {stats.meanLat !== undefined && stats.meanLng !== undefined && (
              <>
                <StatItem label={t.meanLat} value={stats.meanLat.toFixed(6) + "°"} />
                <StatItem label={t.meanLng} value={stats.meanLng.toFixed(6) + "°"} />
              </>
            )}
          </div>
          <p className="text-xs text-gray-400 mt-1">
            {t.cepNote}
          </p>
        </div>
      )}

      {/* UBX-specific stats */}
      {(lastFixType !== undefined || lastHAcc !== undefined || lastPDOP !== undefined || lastAntenna !== undefined) && (
        <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-2">UBX</p>
          <div className="grid grid-cols-2 gap-3">
            {lastFixType !== undefined && (
              <StatItem label={t.ubxFixType} value={fixTypeLabel(lastFixType)} />
            )}
            {lastHAcc !== undefined && (
              <StatItem label={t.ubxHAcc} value={`${lastHAcc.toFixed(2)} m`} />
            )}
            {lastVAcc !== undefined && (
              <StatItem label={t.ubxVAcc} value={`${lastVAcc.toFixed(2)} m`} />
            )}
            {lastPDOP !== undefined && (
              <StatItem label={t.ubxPDOP} value={lastPDOP.toFixed(2)} />
            )}
            {lastVDOP !== undefined && (
              <StatItem label={t.ubxVDOP} value={lastVDOP.toFixed(2)} />
            )}
            {lastHDOP !== undefined && (
              <StatItem label={t.ubxHDOP} value={lastHDOP.toFixed(2)} />
            )}
            {lastAntenna !== undefined && (
              <StatItem label={t.ubxAntenna} value={antennaStatusLabel(lastAntenna)} />
            )}
          </div>
        </div>
      )}

      {/* UBX PPK info */}
      {ubxData && (
        <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-2">{t.ubxPpkExportTitle}</p>
          {ubxData.rawObservations.length > 0 ? (
            <div className="grid grid-cols-2 gap-3">
              <StatItem label={t.ubxRawxEpochs} value={String(ubxData.rawObservations.length)} />
              <StatItem label={t.ubxNavMessages} value={String(ubxData.navMessages.length)} />
            </div>
          ) : (
            <p className="text-xs text-gray-400">{t.ubxNoPpkData}</p>
          )}
          {ubxData.messageCounts && Object.keys(ubxData.messageCounts).length > 0 && (
            <details className="mt-2">
              <summary className="text-xs text-gray-500 dark:text-gray-400 cursor-pointer">{t.ubxMessageStats}</summary>
              <div className="mt-1 text-xs text-gray-500 dark:text-gray-400 font-mono space-y-0.5">
                {Object.entries(ubxData.messageCounts).map(([k, v]) => (
                  <div key={k}>{k}: {v}</div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* Display options */}
      <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
        <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-2">{t.displayOptionsTitle}</p>
        <label className="block text-xs text-gray-700 dark:text-gray-300 mb-2">
          <span className="block mb-1">{t.timeZoneTitle}</span>
          <select
            value={displayTimeZone}
            onChange={(e) => onDisplayTimeZoneChange(e.target.value)}
            className="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-xs"
            aria-label={t.timeZoneTitle}
          >
            <option value="auto">{t.timeZoneBrowser} ({browserTimeZone()})</option>
            {timeZoneOptions.map((zone) => (
              <option key={zone} value={zone}>{zone}</option>
            ))}
          </select>
        </label>
        {hasSpeeds && (
          <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer">
            <input
              type="checkbox"
              checked={colorBySpeed}
              onChange={(e) => setColorBySpeed(e.target.checked)}
              className="rounded"
            />
            {t.colorBySpeed}
          </label>
        )}
      </div>
    </div>
  );
}

type ChartId = "speed" | "alt" | "satellites" | "scatter" | "enu" | "accuracy" | "dop";

function ChartPanel({ points, seekIndex, t, timeZone }: { points: GpsPoint[]; seekIndex: number; t: Translations; timeZone?: string }) {
  const hasSpeeds = points.some((p) => p.speed !== undefined);
  const hasAlt = points.some((p) => p.altitude !== undefined);
  const hasSatellites = points.some((p) => p.satellites !== undefined);
  const hasAccuracy = points.some((p) => p.hAcc !== undefined || p.vAcc !== undefined);
  const hasDop = points.some((p) => p.pDOP !== undefined || p.hDOP !== undefined || p.vDOP !== undefined);

  const [hoveredPoint, setHoveredPoint] = useState<{
    x: number;
    y: number;
    lines: string[];
    chartId: ChartId;
  } | null>(null);

  // Compute ENU coordinates relative to mean position
  const enuData = useMemo(() => {
    if (points.length === 0) return [];
    const meanLat = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const meanLng = points.reduce((s, p) => s + p.lng, 0) / points.length;
    const alts = points.filter((p) => p.altitude !== undefined).map((p) => p.altitude as number);
    const meanAlt = alts.length > 0 ? alts.reduce((s, a) => s + a, 0) / alts.length : 0;
    const R = 6371000;
    const cosLat = Math.cos((meanLat * Math.PI) / 180);
    return points.map((p) => ({
      e: R * cosLat * ((p.lng - meanLng) * Math.PI) / 180,
      n: R * ((p.lat - meanLat) * Math.PI) / 180,
      u: p.altitude !== undefined ? p.altitude - meanAlt : 0,
      hasAlt: p.altitude !== undefined,
      timestamp: p.timestamp,
    }));
  }, [points]);

  if (!hasSpeeds && !hasAlt && !hasSatellites && enuData.length === 0 && !hasAccuracy && !hasDop) {
    return (
      <div className="p-4 text-sm text-gray-500 dark:text-gray-400">
        {t.noChartData}
      </div>
    );
  }

  // Downsample to max 200 points for time-series performance
  const step = Math.max(1, Math.floor(points.length / 200));
  const sampled = points.filter((_, i) => i % step === 0);
  const enuSampled = enuData.filter((_, i) => i % step === 0);

  // Scatter: max 500 points
  const scatterStep = Math.max(1, Math.floor(enuData.length / 500));
  const scatterData = enuData.filter((_, i) => i % scatterStep === 0);

  const chartWidth = 260;
  const chartHeight = 80;

  const renderSvgTooltip = (
    x: number,
    y: number,
    lines: string[],
    cw = chartWidth,
    ch = chartHeight
  ) => {
    const PADDING = 5;
    const LINE_H = 13;
    const tooltipW = 160;
    const tooltipH = lines.length * LINE_H + PADDING * 2;
    const tx = x > cw / 2 ? x - tooltipW - 4 : x + 4;
    const ty = Math.max(2, Math.min(y - tooltipH / 2, ch - tooltipH - 2));
    return (
      <g style={{ pointerEvents: "none" }}>
        <rect x={tx} y={ty} width={tooltipW} height={tooltipH} rx={3} ry={3} fill="rgba(0,0,0,0.72)" />
        {lines.map((line, i) => (
          <text
            key={i}
            x={tx + PADDING}
            y={ty + PADDING + (i + 1) * LINE_H - 2}
            fontSize="10"
            fill="white"
            fontFamily="sans-serif"
          >
            {line}
          </text>
        ))}
      </g>
    );
  };

  // Speed chart
  const maxSpeed = Math.max(...sampled.map((p) => p.speed ?? 0));

  // Altitude chart
  const altSampled = sampled.filter((p) => p.altitude !== undefined);
  const minAlt = altSampled.length ? Math.min(...altSampled.map((p) => p.altitude!)) : 0;
  const maxAlt = altSampled.length ? Math.max(...altSampled.map((p) => p.altitude!)) : 0;
  const altRange = maxAlt - minAlt || 1;

  // Satellites chart
  const satSampled = sampled.filter((p) => p.satellites !== undefined);
  const maxSat = satSampled.length ? Math.max(...satSampled.map((p) => p.satellites!)) : 1;

  // ENU deviation chart — common y-axis across E, N (and U if altitude exists)
  const enuEN = enuSampled;
  const enuU = enuSampled.filter((d) => d.hasAlt);
  const allVals = [
    ...enuEN.map((d) => d.e),
    ...enuEN.map((d) => d.n),
    ...(hasAlt ? enuU.map((d) => d.u) : []),
  ];
  const enuMin = allVals.length ? Math.min(...allVals) : -1;
  const enuMax = allVals.length ? Math.max(...allVals) : 1;
  const enuRange = enuMax - enuMin || 1;
  const enuToY = (v: number) => chartHeight - ((v - enuMin) / enuRange) * chartHeight;

  // Seek position derived from the original (unsampled) index
  const seekX = (seekIndex / (points.length - 1 || 1)) * chartWidth;
  const seekSpeedY =
    points[seekIndex]?.speed !== undefined
      ? chartHeight - ((points[seekIndex].speed ?? 0) / (maxSpeed || 1)) * chartHeight
      : null;
  const seekAltY =
    points[seekIndex]?.altitude !== undefined
      ? chartHeight - ((points[seekIndex].altitude! - minAlt) / altRange) * chartHeight
      : null;
  const seekSatY =
    points[seekIndex]?.satellites !== undefined
      ? chartHeight - (points[seekIndex].satellites! / (maxSat || 1)) * chartHeight
      : null;
  const seekEnuY = enuData[seekIndex] !== undefined ? enuToY(enuData[seekIndex].e) : null;

  // Scatter — equal aspect ratio around centroid
  const scatterEMin = scatterData.length ? Math.min(...scatterData.map((d) => d.e)) : -1;
  const scatterEMax = scatterData.length ? Math.max(...scatterData.map((d) => d.e)) : 1;
  const scatterNMin = scatterData.length ? Math.min(...scatterData.map((d) => d.n)) : -1;
  const scatterNMax = scatterData.length ? Math.max(...scatterData.map((d) => d.n)) : 1;
  const scatterSpan = Math.max(scatterEMax - scatterEMin, scatterNMax - scatterNMin, 0.001);
  const scatterEMid = (scatterEMax + scatterEMin) / 2;
  const scatterNMid = (scatterNMax + scatterNMin) / 2;
  const scatterSize = 200;
  const pad = 10;
  const inner = scatterSize - pad * 2;
  const toSX = (e: number) => pad + ((e - scatterEMid) / scatterSpan + 0.5) * inner;
  const toSY = (n: number) => pad + (1 - ((n - scatterNMid) / scatterSpan + 0.5)) * inner;

  return (
    <div className="p-3 space-y-4">
      {/* Speed */}
      {hasSpeeds && (
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.speedChartTitle}</p>
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
            onMouseLeave={() => setHoveredPoint(null)}
          >
            <polyline
              points={sampled
                .map((p, i) => {
                  const x = (i / (sampled.length - 1 || 1)) * chartWidth;
                  const y = chartHeight - ((p.speed ?? 0) / (maxSpeed || 1)) * chartHeight;
                  return `${x},${y}`;
                })
                .join(" ")}
              fill="none"
              stroke="#3b82f6"
              strokeWidth="1.5"
            />
            {sampled.map((p, i) => {
              const x = (i / (sampled.length - 1 || 1)) * chartWidth;
              const y = chartHeight - ((p.speed ?? 0) / (maxSpeed || 1)) * chartHeight;
              const lines = [
                t.speedTooltip((p.speed ?? 0).toFixed(1)),
                ...(p.timestamp ? [formatDateTimeTz(p.timestamp, timeZone)] : []),
              ];
              return (
                <circle
                  key={i}
                  cx={x}
                  cy={y}
                  r={6}
                  fill="transparent"
                  stroke="none"
                  style={{ cursor: "crosshair" }}
                  onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "speed" })}
                />
              );
            })}
            {hoveredPoint?.chartId === "speed" &&
              renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
            {/* Seek position marker */}
            <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
            {seekSpeedY !== null && (
              <circle cx={seekX} cy={seekSpeedY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
            )}
          </svg>
          <p className="text-xs text-gray-400 text-right">{t.speedMax(maxSpeed.toFixed(1))}</p>
        </div>
      )}

      {/* Altitude */}
      {hasAlt && (
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.altChartTitle}</p>
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
            onMouseLeave={() => setHoveredPoint(null)}
          >
            <polyline
              points={altSampled
                .map((p, i, arr) => {
                  const x = (i / (arr.length - 1 || 1)) * chartWidth;
                  const y = chartHeight - ((p.altitude! - minAlt) / altRange) * chartHeight;
                  return `${x},${y}`;
                })
                .join(" ")}
              fill="none"
              stroke="#10b981"
              strokeWidth="1.5"
            />
            {altSampled.map((p, i, arr) => {
              const x = (i / (arr.length - 1 || 1)) * chartWidth;
              const y = chartHeight - ((p.altitude! - minAlt) / altRange) * chartHeight;
              const lines = [
                t.altTooltip(p.altitude!.toFixed(1)),
                ...(p.timestamp ? [formatDateTimeTz(p.timestamp, timeZone)] : []),
              ];
              return (
                <circle
                  key={i}
                  cx={x}
                  cy={y}
                  r={6}
                  fill="transparent"
                  stroke="none"
                  style={{ cursor: "crosshair" }}
                  onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "alt" })}
                />
              );
            })}
            {hoveredPoint?.chartId === "alt" &&
              renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
            {/* Seek position marker */}
            <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
            {seekAltY !== null && (
              <circle cx={seekX} cy={seekAltY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
            )}
          </svg>
          <p className="text-xs text-gray-400 text-right">
            {t.altRangeLabel(minAlt.toFixed(0), maxAlt.toFixed(0))}
          </p>
        </div>
      )}

      {/* Satellites */}
      {hasSatellites && (
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.satChartTitle}</p>
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
            onMouseLeave={() => setHoveredPoint(null)}
          >
            <polyline
              points={satSampled
                .map((p, i, arr) => {
                  const x = (i / (arr.length - 1 || 1)) * chartWidth;
                  const y = chartHeight - (p.satellites! / (maxSat || 1)) * chartHeight;
                  return `${x},${y}`;
                })
                .join(" ")}
              fill="none"
              stroke="#a855f7"
              strokeWidth="1.5"
            />
            {satSampled.map((p, i, arr) => {
              const x = (i / (arr.length - 1 || 1)) * chartWidth;
              const y = chartHeight - (p.satellites! / (maxSat || 1)) * chartHeight;
              const lines = [
                t.satTooltip(String(p.satellites)),
                ...(p.timestamp ? [formatDateTimeTz(p.timestamp, timeZone)] : []),
              ];
              return (
                <circle
                  key={i}
                  cx={x}
                  cy={y}
                  r={6}
                  fill="transparent"
                  stroke="none"
                  style={{ cursor: "crosshair" }}
                  onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "satellites" })}
                />
              );
            })}
            {hoveredPoint?.chartId === "satellites" &&
              renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
            {/* Seek position marker */}
            <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
            {seekSatY !== null && (
              <circle cx={seekX} cy={seekSatY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
            )}
          </svg>
          <p className="text-xs text-gray-400 text-right">{t.satMax(String(maxSat))}</p>
        </div>
      )}

      {/* Position scatter — East vs North */}
      {enuData.length > 1 && (
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
            Position scatter — East vs North (m)
          </p>
          <svg
            viewBox={`0 0 ${scatterSize} ${scatterSize}`}
            className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
            onMouseLeave={() => setHoveredPoint(null)}
          >
            {/* Crosshairs at origin (mean position) */}
            <line
              x1={toSX(0)} y1={pad}
              x2={toSX(0)} y2={scatterSize - pad}
              stroke="#d1d5db" strokeWidth="0.5"
              aria-label="North axis"
            >
              <title>North axis (mean position)</title>
            </line>
            <line
              x1={pad} y1={toSY(0)}
              x2={scatterSize - pad} y2={toSY(0)}
              stroke="#d1d5db" strokeWidth="0.5"
              aria-label="East axis"
            >
              <title>East axis (mean position)</title>
            </line>
            {/* Axis labels */}
            <text x={scatterSize - pad - 2} y={toSY(0) - 2} fontSize="10" fill="#9ca3af" textAnchor="end" fontFamily="sans-serif">E</text>
            <text x={toSX(0) + 2} y={pad + 10} fontSize="10" fill="#9ca3af" fontFamily="sans-serif">N</text>
            {/* Data points */}
            {scatterData.map((d, i) => (
              <circle
                key={i}
                cx={toSX(d.e)}
                cy={toSY(d.n)}
                r={2}
                fill="#3b82f6"
                fillOpacity={0.55}
                style={{ cursor: "crosshair" }}
                onMouseEnter={() =>
                  setHoveredPoint({
                    x: toSX(d.e),
                    y: toSY(d.n),
                    lines: [
                      `E: ${d.e.toFixed(2)} m`,
                      `N: ${d.n.toFixed(2)} m`,
                      ...(d.timestamp ? [formatDateTimeTz(d.timestamp, timeZone)] : []),
                    ],
                    chartId: "scatter",
                  })
                }
              />
            ))}
            {hoveredPoint?.chartId === "scatter" &&
              renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines, scatterSize, scatterSize)}
            {/* Seek position marker */}
            {enuData[seekIndex] !== undefined && (
              <circle
                cx={toSX(enuData[seekIndex].e)}
                cy={toSY(enuData[seekIndex].n)}
                r={5}
                fill="#f97316"
                stroke="white"
                strokeWidth="1.5"
                style={{ pointerEvents: "none" }}
              />
            )}
          </svg>
          <p className="text-xs text-gray-400 text-right">
            span {scatterSpan.toFixed(2)} m
          </p>
        </div>
      )}

      {/* ENU deviation from mean */}
      {enuData.length > 1 && (
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
            ENU deviation from mean (m)
          </p>
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
            onMouseLeave={() => setHoveredPoint(null)}
          >
            {/* Zero line */}
            <line
              x1={0} y1={enuToY(0)}
              x2={chartWidth} y2={enuToY(0)}
              stroke="#d1d5db" strokeWidth="0.5" strokeDasharray="3,3"
            />
            {/* East (blue) */}
            <polyline
              points={enuEN
                .map((d, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${enuToY(d.e)}`)
                .join(" ")}
              fill="none"
              stroke="#3b82f6"
              strokeWidth="1.5"
            />
            {/* North (green) */}
            <polyline
              points={enuEN
                .map((d, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${enuToY(d.n)}`)
                .join(" ")}
              fill="none"
              stroke="#10b981"
              strokeWidth="1.5"
            />
            {/* Up (amber, only when altitude available) */}
            {hasAlt && enuU.length > 1 && (
              <polyline
                points={enuU
                  .map((d, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${enuToY(d.u)}`)
                  .join(" ")}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.5"
              />
            )}
            {/* Hover hit-area per sample */}
            {enuEN.map((d, i, arr) => {
              const x = (i / (arr.length - 1 || 1)) * chartWidth;
              const y = enuToY(d.e);
              const lines = [
                `E: ${d.e.toFixed(2)} m`,
                `N: ${d.n.toFixed(2)} m`,
                ...(d.hasAlt ? [`U: ${d.u.toFixed(2)} m`] : []),
                ...(d.timestamp ? [formatDateTimeTz(d.timestamp, timeZone)] : []),
              ];
              return (
                <rect
                  key={i}
                  x={x - 4}
                  y={0}
                  width={8}
                  height={chartHeight}
                  fill="transparent"
                  style={{ cursor: "crosshair" }}
                  onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "enu" })}
                />
              );
            })}
            {hoveredPoint?.chartId === "enu" &&
              renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
            {/* Seek position marker */}
            <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
            {seekEnuY !== null && (
              <circle cx={seekX} cy={seekEnuY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
            )}
          </svg>
          <div className="flex gap-3 mt-1 text-xs">
            <span className="text-blue-500">■ East</span>
            <span className="text-emerald-500">■ North</span>
            {hasAlt && <span className="text-amber-500">■ Up</span>}
          </div>
        </div>
      )}

      {/* Accuracy estimate chart (UBX hAcc / vAcc) */}
      {hasAccuracy && (() => {
        const accSampled = sampled.filter((p) => p.hAcc !== undefined || p.vAcc !== undefined);
        if (accSampled.length === 0) return null;
        const maxAcc = Math.max(...accSampled.map((p) => Math.max(p.hAcc ?? 0, p.vAcc ?? 0)), 1);
        const seekAccY =
          points[seekIndex]?.hAcc !== undefined
            ? chartHeight - (points[seekIndex].hAcc! / maxAcc) * chartHeight
            : null;
        return (
          <div>
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.ubxAccuracyChartTitle}</p>
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
              onMouseLeave={() => setHoveredPoint(null)}
            >
              {/* hAcc (blue) */}
              <polyline
                points={accSampled.filter((p) => p.hAcc !== undefined)
                  .map((p, i, arr) => {
                    const x = (i / (arr.length - 1 || 1)) * chartWidth;
                    const y = chartHeight - (p.hAcc! / maxAcc) * chartHeight;
                    return `${x},${y}`;
                  }).join(" ")}
                fill="none" stroke="#3b82f6" strokeWidth="1.5"
              />
              {/* vAcc (amber) */}
              <polyline
                points={accSampled.filter((p) => p.vAcc !== undefined)
                  .map((p, i, arr) => {
                    const x = (i / (arr.length - 1 || 1)) * chartWidth;
                    const y = chartHeight - (p.vAcc! / maxAcc) * chartHeight;
                    return `${x},${y}`;
                  }).join(" ")}
                fill="none" stroke="#f59e0b" strokeWidth="1.5"
              />
              {accSampled.map((p, i, arr) => {
                const x = (i / (arr.length - 1 || 1)) * chartWidth;
                const y = chartHeight - ((p.hAcc ?? p.vAcc ?? 0) / maxAcc) * chartHeight;
                const lines = [
                  ...(p.hAcc !== undefined ? [t.ubxHAccTooltip(p.hAcc.toFixed(2))] : []),
                  ...(p.vAcc !== undefined ? [t.ubxVAccTooltip(p.vAcc.toFixed(2))] : []),
                  ...(p.timestamp ? [formatDateTimeTz(p.timestamp, timeZone)] : []),
                ];
                return (
                  <circle key={i} cx={x} cy={y} r={6} fill="transparent" stroke="none"
                    style={{ cursor: "crosshair" }}
                    onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "accuracy" })}
                  />
                );
              })}
              {hoveredPoint?.chartId === "accuracy" &&
                renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
              <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
              {seekAccY !== null && (
                <circle cx={seekX} cy={seekAccY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
              )}
            </svg>
            <div className="flex gap-3 mt-1 text-xs">
              <span className="text-blue-500">■ {t.ubxHAcc}</span>
              <span className="text-amber-500">■ {t.ubxVAcc}</span>
            </div>
          </div>
        );
      })()}

      {/* DOP chart (UBX NAV-DOP) */}
      {hasDop && (() => {
        const dopSampled = sampled.filter((p) => p.pDOP !== undefined || p.hDOP !== undefined || p.vDOP !== undefined);
        if (dopSampled.length === 0) return null;
        const maxDop = Math.max(...dopSampled.map((p) => Math.max(p.pDOP ?? 0, p.hDOP ?? 0, p.vDOP ?? 0)), 1);
        const seekDopY =
          points[seekIndex]?.pDOP !== undefined
            ? chartHeight - (points[seekIndex].pDOP! / maxDop) * chartHeight
            : null;
        return (
          <div>
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.ubxDopChartTitle}</p>
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
              onMouseLeave={() => setHoveredPoint(null)}
            >
              {/* PDOP (purple) */}
              <polyline
                points={dopSampled.filter((p) => p.pDOP !== undefined)
                  .map((p, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${chartHeight - (p.pDOP! / maxDop) * chartHeight}`)
                  .join(" ")}
                fill="none" stroke="#a855f7" strokeWidth="1.5"
              />
              {/* HDOP (blue) */}
              <polyline
                points={dopSampled.filter((p) => p.hDOP !== undefined)
                  .map((p, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${chartHeight - (p.hDOP! / maxDop) * chartHeight}`)
                  .join(" ")}
                fill="none" stroke="#3b82f6" strokeWidth="1.5"
              />
              {/* VDOP (amber) */}
              <polyline
                points={dopSampled.filter((p) => p.vDOP !== undefined)
                  .map((p, i, arr) => `${(i / (arr.length - 1 || 1)) * chartWidth},${chartHeight - (p.vDOP! / maxDop) * chartHeight}`)
                  .join(" ")}
                fill="none" stroke="#f59e0b" strokeWidth="1.5"
              />
              {dopSampled.map((p, i, arr) => {
                const x = (i / (arr.length - 1 || 1)) * chartWidth;
                const y = chartHeight - ((p.pDOP ?? p.hDOP ?? p.vDOP ?? 0) / maxDop) * chartHeight;
                const lines = [
                  ...(p.pDOP !== undefined ? [t.ubxPDopTooltip(p.pDOP.toFixed(2))] : []),
                  ...(p.hDOP !== undefined ? [t.ubxHDopTooltip(p.hDOP.toFixed(2))] : []),
                  ...(p.timestamp ? [formatDateTimeTz(p.timestamp, timeZone)] : []),
                ];
                return (
                  <circle key={i} cx={x} cy={y} r={6} fill="transparent" stroke="none"
                    style={{ cursor: "crosshair" }}
                    onMouseEnter={() => setHoveredPoint({ x, y, lines, chartId: "dop" })}
                  />
                );
              })}
              {hoveredPoint?.chartId === "dop" &&
                renderSvgTooltip(hoveredPoint.x, hoveredPoint.y, hoveredPoint.lines)}
              <line x1={seekX} y1={0} x2={seekX} y2={chartHeight} stroke="#f97316" strokeWidth="1" strokeDasharray="3,2" opacity={0.7} style={{ pointerEvents: "none" }} />
              {seekDopY !== null && (
                <circle cx={seekX} cy={seekDopY} r={4} fill="#f97316" stroke="white" strokeWidth="1.5" style={{ pointerEvents: "none" }} />
              )}
            </svg>
            <div className="flex gap-3 mt-1 text-xs">
              <span className="text-purple-500">■ {t.ubxPDOP}</span>
              <span className="text-blue-500">■ {t.ubxHDOP}</span>
              <span className="text-amber-500">■ {t.ubxVDOP}</span>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// ─── Satellite Panel ──────────────────────────────────────────────────────────

/** Colour scheme per satellite constellation. */
const CONSTELLATION_COLORS: Record<Constellation, string> = {
  GPS:      "#3b82f6", // blue
  GLONASS:  "#ef4444", // red
  Galileo:  "#10b981", // green
  BeiDou:   "#f59e0b", // amber
  QZSS:     "#a855f7", // purple
  SBAS:     "#6b7280", // gray
  Unknown:  "#9ca3af", // light gray
};

function SatellitePanel({
  satellites,
  fileFormat,
  seekIndex,
  satelliteHistory,
  t,
}: {
  satellites: SatelliteInfo[];
  fileFormat: FileFormat;
  seekIndex: number;
  satelliteHistory: SatelliteInfo[][];
  t: Translations;
}) {
  // Pick the most recent non-empty snapshot at or before seekIndex
  const displaySatellites = useMemo(() => {
    if (satelliteHistory.length === 0) return satellites;
    for (let i = seekIndex; i >= 0; i--) {
      if (satelliteHistory[i]?.length > 0) return satelliteHistory[i];
    }
    return satellites;
  }, [seekIndex, satelliteHistory, satellites]);

  if (fileFormat !== "nmea" && fileFormat !== "ubx") {
    return (
      <div className="p-4 text-sm text-gray-500 dark:text-gray-400">
        {t.satelliteUbxOnly}
      </div>
    );
  }
  if (displaySatellites.length === 0) {
    return (
      <div className="p-4 text-sm text-gray-500 dark:text-gray-400">
        {t.noSatelliteData}
      </div>
    );
  }

  const SIZE  = 200; // viewBox side length for skyplot
  const CX    = SIZE / 2;
  const CY    = SIZE / 2;
  const R     = 90;  // radius of the 0° elevation ring

  /**
   * Convert elevation / azimuth to SVG (x, y) on the polar plot.
   * 90° elevation → centre, 0° elevation → outer edge.
   * 0° azimuth = North = top.
   */
  function toSkyXY(elevation: number, azimuth: number) {
    const r   = R * (1 - Math.max(0, Math.min(90, elevation)) / 90);
    const rad = (azimuth * Math.PI) / 180;
    return {
      x: CX + r * Math.sin(rad),
      y: CY - r * Math.cos(rad),
    };
  }

  return (
    <div className="p-3 space-y-4">
      {/* Legend */}
      <div>
        <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
          {t.satelliteSkyplot(String(displaySatellites.length))}
        </p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 mb-2">
          {(Object.entries(CONSTELLATION_COLORS) as [Constellation, string][])
            .filter(([c]) => displaySatellites.some((s) => s.constellation === c))
            .map(([c, color]) => (
              <span key={c} className="text-xs flex items-center gap-1">
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <circle cx="5" cy="5" r="4" fill={color} />
                </svg>
                {c}
              </span>
            ))}
          <span className="text-xs text-gray-400" aria-label={`${t.inUse} / ${t.inView}`}>
            <span aria-hidden="true">●</span> {t.inUse} / <span aria-hidden="true">○</span> {t.inView}
          </span>
        </div>

        {/* ── Skyplot ── */}
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
          aria-label="Skyplot"
        >
          {/* Elevation rings: 0°, 30°, 60°, 90° */}
          {[0, 30, 60].map((el) => {
            const r = R * (1 - el / 90);
            return (
              <circle
                key={el}
                cx={CX}
                cy={CY}
                r={r}
                fill="none"
                stroke="#d1d5db"
                strokeWidth="0.5"
              />
            );
          })}
          {/* Crosshairs */}
          <line x1={CX} y1={CY - R} x2={CX} y2={CY + R} stroke="#d1d5db" strokeWidth="0.5" />
          <line x1={CX - R} y1={CY} x2={CX + R} y2={CY} stroke="#d1d5db" strokeWidth="0.5" />
          {/* Cardinal direction labels */}
          <text x={CX} y={CY - R - 4} textAnchor="middle" fontSize="9" fill="#9ca3af" fontFamily="sans-serif">N</text>
          <text x={CX} y={CY + R + 11} textAnchor="middle" fontSize="9" fill="#9ca3af" fontFamily="sans-serif">S</text>
          <text x={CX + R + 4} y={CY + 3} textAnchor="start" fontSize="9" fill="#9ca3af" fontFamily="sans-serif">E</text>
          <text x={CX - R - 4} y={CY + 3} textAnchor="end" fontSize="9" fill="#9ca3af" fontFamily="sans-serif">W</text>
          {/* Elevation ring labels */}
          <text x={CX + 2} y={CY - R * (1 - 30 / 90) - 2} fontSize="7" fill="#9ca3af" fontFamily="sans-serif">30°</text>
          <text x={CX + 2} y={CY - R * (1 - 60 / 90) - 2} fontSize="7" fill="#9ca3af" fontFamily="sans-serif">60°</text>

          {/* Satellites */}
          {displaySatellites.map((sat) => {
            const { x, y } = toSkyXY(sat.elevation, sat.azimuth);
            const color = CONSTELLATION_COLORS[sat.constellation];
            const r = 6;
            const labelOffset = 7;
            return (
              <g key={`${sat.constellation}:${sat.prn}`}>
                <title>{t.satTooltipTitle(sat.constellation, String(sat.prn), String(sat.elevation), String(sat.azimuth), sat.snr !== null ? String(sat.snr) : "—", sat.used)}</title>
                {/* Satellite dot: filled = used in fix, outlined = in view only */}
                <circle
                  cx={x}
                  cy={y}
                  r={r}
                  fill={sat.used ? color : "none"}
                  stroke={color}
                  strokeWidth={1.5}
                />
                {/* PRN label */}
                <text
                  x={x + labelOffset}
                  y={y + 3}
                  fontSize="7"
                  fill={color}
                  fontFamily="sans-serif"
                  fontWeight={sat.used ? "bold" : "normal"}
                >
                  {sat.prn}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* ── SNR Bar Chart ── */}
      <div>
        <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
          {t.snrChartTitle}
        </p>
        <SkyplotSnrBars satellites={displaySatellites} t={t} />
      </div>

      {/* ── Satellite Table ── */}
      <div>
        <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
          {t.satelliteListTitle}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
                <th className="text-left py-1 pr-2">{t.satColSat}</th>
                <th className="text-right py-1 pr-2">{t.satColElevation}</th>
                <th className="text-right py-1 pr-2">{t.satColAzimuth}</th>
                <th className="text-right py-1 pr-2">{t.satColSnr}</th>
                <th className="text-center py-1">{t.satColUsed}</th>
              </tr>
            </thead>
            <tbody>
              {displaySatellites.map((sat) => {
                const color = CONSTELLATION_COLORS[sat.constellation];
                return (
                  <tr
                    key={`${sat.constellation}:${sat.prn}`}
                    className="border-b border-gray-100 dark:border-gray-800"
                  >
                    <td className="py-0.5 pr-2 font-medium" style={{ color }}>
                      {sat.constellation[0]}{sat.prn}
                    </td>
                    <td className="text-right py-0.5 pr-2 text-gray-700 dark:text-gray-300">
                      {sat.elevation}°
                    </td>
                    <td className="text-right py-0.5 pr-2 text-gray-700 dark:text-gray-300">
                      {sat.azimuth}°
                    </td>
                    <td className="text-right py-0.5 pr-2 text-gray-700 dark:text-gray-300">
                      {sat.snr !== null ? sat.snr : "—"}
                    </td>
                    <td className="text-center py-0.5">
                      {sat.used ? (
                        <span className="text-green-600 dark:text-green-400">✓</span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** Vertical bar chart showing SNR per satellite, colour-coded by constellation. */
function SkyplotSnrBars({ satellites, t }: { satellites: SatelliteInfo[]; t: Translations }) {
  const tracked = satellites.filter((s) => s.snr !== null);
  if (tracked.length === 0) {
    return (
      <p className="text-xs text-gray-400">{t.noSnrData}</p>
    );
  }
  const maxSnr = Math.max(...tracked.map((s) => s.snr as number), 50);
  const barW   = 14;
  const gap    = 3;
  const chartH = 80;
  const totalW = tracked.length * (barW + gap) - gap;

  return (
    <svg
      viewBox={`0 0 ${Math.max(totalW, 200)} ${chartH + 20}`}
      className="w-full border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800"
      aria-label="SNR bar chart"
    >
      {/* Reference lines at 30 and 50 dBHz */}
      {[30, 50].map((ref) => {
        const y = chartH - (ref / maxSnr) * chartH;
        return (
          <g key={ref}>
            <line
              x1={0} y1={y}
              x2={Math.max(totalW, 200)} y2={y}
              stroke="#d1d5db"
              strokeWidth="0.5"
              strokeDasharray="3,3"
            />
            <text x={2} y={y - 1} fontSize="7" fill="#9ca3af" fontFamily="sans-serif">
              {ref}
            </text>
          </g>
        );
      })}

      {tracked.map((sat, i) => {
        const x   = i * (barW + gap);
        const snr = sat.snr as number;
        const bh  = (snr / maxSnr) * chartH;
        const y   = chartH - bh;
        const color = CONSTELLATION_COLORS[sat.constellation];
        return (
          <g key={`${sat.constellation}:${sat.prn}`}>
            <title>{t.snrBarTooltip(sat.constellation, String(sat.prn), String(snr), sat.used)}</title>
            <rect
              x={x}
              y={y}
              width={barW}
              height={bh}
              fill={sat.used ? color : "none"}
              stroke={color}
              strokeWidth={1}
              rx={1}
            />
            {/* SNR value above bar */}
            <text
              x={x + barW / 2}
              y={y - 1}
              textAnchor="middle"
              fontSize="6"
              fill={color}
              fontFamily="sans-serif"
            >
              {snr}
            </text>
            {/* PRN label below */}
            <text
              x={x + barW / 2}
              y={chartH + 10}
              textAnchor="middle"
              fontSize="7"
              fill={color}
              fontFamily="sans-serif"
              fontWeight={sat.used ? "bold" : "normal"}
            >
              {sat.prn}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function RawPanel({ sentences, fileFormat, ubxData, t }: { sentences: string[]; fileFormat: FileFormat; ubxData: ParsedUbx | null; t: Translations }) {
  if (fileFormat === "ubx" && ubxData) {
    return (
      <div className="p-3 space-y-3">
        <div>
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{t.ubxMessageStats}</p>
          <div className="font-mono text-xs bg-gray-900 text-green-400 rounded p-2 h-40 overflow-y-auto">
            {Object.entries(ubxData.messageCounts).sort(([, a], [, b]) => b - a).map(([k, v]) => (
              <div key={k}>{k.padEnd(12)} {v}</div>
            ))}
          </div>
        </div>
        {ubxData.rawObservations.length > 0 && (
          <div>
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
              {t.ubxRawxEpochs}: {ubxData.rawObservations.length}
            </p>
            <div className="font-mono text-xs bg-gray-900 text-green-400 rounded p-2 h-40 overflow-y-auto whitespace-nowrap">
              {ubxData.rawObservations.slice(0, 200).map((epoch, i) => (
                <div key={i}>
                  tow={epoch.tow.toFixed(3)} wk={epoch.week} n={epoch.obs.length}
                </div>
              ))}
              {ubxData.rawObservations.length > 200 && (
                <div className="text-gray-500">… {ubxData.rawObservations.length - 200} more</div>
              )}
            </div>
          </div>
        )}
        {ubxData.clockHistory.length > 0 && (
          <div>
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
              NAV-CLOCK ({ubxData.clockHistory.length})
            </p>
            <div className="font-mono text-xs bg-gray-900 text-green-400 rounded p-2 h-32 overflow-y-auto whitespace-nowrap">
              {ubxData.clockHistory.slice(0, 100).map((c, i) => (
                <div key={i}>iTow={c.iTow} clkB={c.clkB}ns drift={c.clkD}ns/s</div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (fileFormat !== "nmea" || sentences.length === 0) {
    return (
      <div className="p-4 text-sm text-gray-500 dark:text-gray-400">
        {t.rawNmeaOnly}
      </div>
    );
  }
  return (
    <div className="p-3">
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
        {t.rawTotalSentences(sentences.length.toLocaleString())}
      </p>
      <div className="font-mono text-xs bg-gray-900 text-green-400 rounded p-2 h-64 overflow-y-auto whitespace-nowrap">
        {sentences.slice(0, 500).map((s, i) => (
          <div key={i} className="leading-4">{s}</div>
        ))}
        {sentences.length > 500 && (
          <div className="text-gray-500">{t.rawMoreSentences(String(sentences.length - 500))}</div>
        )}
      </div>
    </div>
  );
}
