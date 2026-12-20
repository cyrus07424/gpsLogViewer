"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  buildTooltipContent, buildTrackGeoJSON, DEFAULT_MAP_LABELS, resolvePointBearing,
  type MapViewProps,
} from "../lib/mapUtils";
import type { Translations } from "../lib/i18n";
import {
  buildMachglScriptUrl, normalizeApiKey,
  resolveMachglBasemap, type MachglBasemapId,
} from "../lib/machgl";

type UiLabels = Pick<Translations,
  | "basemapTitle" | "geoloniaBasic" | "geoloniaGsi" | "plateau3d"
  | "mapLoadError" | "machglApiKeyRequired"
>;

const GEOLONIA_API_KEY = normalizeApiKey(process.env.NEXT_PUBLIC_GEOLONIA_API_KEY ?? "");

/**
 * Minimal structural view of the MachGL runtime.
 *
 * Verified against the pinned v0.1.1 UMD bundle served from the CDN URL
 * below: it registers a global `MachGL` namespace with MapLibre-derived
 * `Map`, `Marker`, `Popup`, `NavigationControl` and `LngLatBounds`
 * classes (no `AttributionControl` export — attribution is a Map
 * constructor option instead). `MachGL.Map` accepts a
 * Geolonia style name (default `geolonia/basic-v2`) and an `apiKey` option,
 * and reads the key from the script URL's `geolonia-api-key` parameter when
 * the option is omitted. Only the subset this component uses is declared
 * here, so the view does not depend on MachGL internals beyond that surface.
 */
interface MachglMap {
  addControl(control: unknown, position?: string): void;
  on(type: string, listener: (event: { error: Error }) => void): void;
  on(type: string, layerId: string, listener: (event: maplibregl.MapLayerMouseEvent) => void): void;
  off(type: string, layerId: string, listener: (event: maplibregl.MapLayerMouseEvent) => void): void;
  addSource(id: string, source: unknown): void;
  getSource(id: string): { setData(data: unknown): void } | undefined;
  addLayer(layer: unknown): void;
  getLayer(id: string): unknown;
  setStyle(style: string, options?: { diff: boolean }): void;
  setBearing(bearing: number): void;
  easeTo(options: { pitch: number }): void;
  fitBounds(bounds: maplibregl.LngLatBounds, options?: unknown): void;
  jumpTo(options: { center: [number, number] }): void;
  remove(): void;
}

interface MachglNamespace {
  Map?: new (options: Record<string, unknown>) => MachglMap;
  Marker?: typeof maplibregl.Marker;
  Popup?: typeof maplibregl.Popup;
  NavigationControl?: typeof maplibregl.NavigationControl;
  LngLatBounds?: typeof maplibregl.LngLatBounds;
}

function machglNamespace(): MachglNamespace | undefined {
  const win = window as unknown as {
    MachGL?: MachglNamespace;
    machgl?: MachglNamespace;
    geolonia?: MachglNamespace;
  };
  return win.MachGL ?? win.machgl ?? win.geolonia;
}

let scriptPromise: Promise<MachglNamespace> | null = null;

/** Load the MachGL CDN script once and resolve with its global namespace. */
function loadMachgl(): Promise<MachglNamespace> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<MachglNamespace>((resolve, reject) => {
    const existing = machglNamespace();
    if (existing?.Map) {
      resolve(existing);
      return;
    }
    const script = document.createElement("script");
    script.id = "machgl-script";
    script.src = buildMachglScriptUrl(GEOLONIA_API_KEY);
    // Plain script tag at the version-pinned URL, as in Geolonia's
    // official documentation; no SRI (see MACHGL_SCRIPT_BASE).
    script.async = true;
    script.onload = () => {
      const started = Date.now();
      const check = () => {
        const namespace = machglNamespace();
        if (namespace?.Map) {
          resolve(namespace);
        } else if (Date.now() - started > 10000) {
          reject(new Error("MachGL script loaded but its Map API is unavailable"));
        } else {
          setTimeout(check, 50);
        }
      };
      check();
    };
    script.onerror = () => reject(new Error("Failed to load the MachGL script"));
    document.head.appendChild(script);
  });
  // Allow a later retry after a failed load (e.g. transient network error).
  scriptPromise.catch(() => { scriptPromise = null; });
  return scriptPromise;
}

function createMarkerElement(color: string, size: number): HTMLDivElement {
  const element = document.createElement("div");
  Object.assign(element.style, {
    background: color, width: `${size}px`, height: `${size}px`, borderRadius: "50%",
    border: "2px solid white", boxShadow: "0 1px 4px rgba(0,0,0,0.4)", boxSizing: "border-box",
  });
  return element;
}

function createArrowElement(): HTMLDivElement {
  const element = document.createElement("div");
  element.style.width = "28px";
  element.style.height = "28px";
  element.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><polygon points="14,2 22,24 14,19 6,24" fill="#f97316" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
  return element;
}

export default function MachGLView({
  points, colorBySpeed, seekPoint, seekIndex, markerType = "circle",
  centerOnMarker = false, headingUp = false, mapLabels, uiLabels, timeZone,
}: MapViewProps & { uiLabels: UiLabels }) {
  const labels = mapLabels ?? DEFAULT_MAP_LABELS;
  const containerRef = useRef<HTMLDivElement>(null);
  const [namespace, setNamespace] = useState<MachglNamespace | null>(null);
  const [map, setMap] = useState<MachglMap | null>(null);
  const [basemap, setBasemap] = useState<MachglBasemapId>("geolonia-basic");
  const [styleRevision, setStyleRevision] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const seekMarkerRef = useRef<maplibregl.Marker | null>(null);
  const seekPopupRef = useRef<maplibregl.Popup | null>(null);
  const basemapRef = useRef(basemap);
  basemapRef.current = basemap;
  const trackData = useMemo(() => buildTrackGeoJSON(points, colorBySpeed), [points, colorBySpeed]);

  useEffect(() => {
    let cancelled = false;
    loadMachgl()
      .then((loaded) => { if (!cancelled) setNamespace(loaded); })
      .catch((error) => {
        console.error("MachGL initialization failed:", error);
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!namespace?.Map || !containerRef.current) return;
    let instance: MachglMap;
    try {
      instance = new namespace.Map({
        container: containerRef.current,
        style: resolveMachglBasemap(basemapRef.current).style,
        ...(GEOLONIA_API_KEY ? { apiKey: GEOLONIA_API_KEY } : {}),
        center: [139.7671, 35.6812], zoom: 13, maxZoom: 22,
        // Use MachGL's built-in compact attribution: the pinned v0.1.1
        // UMD build exports no AttributionControl class, and MapLibre's
        // control is not compatible with MachGL's Map (its onAdd calls
        // the MapLibre-internal _getUIString, which MachGL lacks).
        attributionControl: { compact: true },
        // MachGL enables its own NavigationControl at the top-right by
        // default, where it collides with this viewer's engine switcher
        // and basemap selector. Disable the built-in one; the explicit
        // bottom-right control below (same as the MapLibre view) is used
        // instead.
        navigationControl: false,
      });
    } catch (error) {
      console.error("MachGL initialization failed:", error);
      setLoadError(error instanceof Error ? error.message : String(error));
      return;
    }
    // Only MachGL's own controls are added: MapLibre's control classes
    // rely on MapLibre Map internals that MachGL does not implement.
    if (namespace.NavigationControl) {
      instance.addControl(new namespace.NavigationControl(), "bottom-right");
    }
    instance.on("error", (event) => {
      console.error("MachGL map error:", event.error);
      setLoadError(event.error.message);
    });
    instance.on("style.load", () => {
      instance.addSource("track", {
        type: "geojson", data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: "track-line", type: "line", source: "track",
        paint: { "line-color": ["get", "color"], "line-width": 4, "line-opacity": 0.85 },
      });
      instance.addLayer({
        id: "track-hover", type: "line", source: "track",
        paint: { "line-color": "#000000", "line-width": 20, "line-opacity": 0 },
      });
      instance.easeTo({ pitch: resolveMachglBasemap(basemapRef.current).pitch });
      setStyleRevision((revision) => revision + 1);
    });
    setMap(instance);
    return () => { instance.remove(); };
  }, [namespace]);

  useEffect(() => {
    if (!map) return;
    setLoadError(null);
    map.setStyle(resolveMachglBasemap(basemap).style, { diff: false });
  }, [map, basemap]);

  useEffect(() => {
    if (!map) return;
    map.getSource("track")?.setData(trackData);
  }, [map, styleRevision, trackData]);

  useEffect(() => {
    if (!map || !namespace || points.length === 0) return;
    const Marker = namespace.Marker ?? maplibregl.Marker;
    const Popup = namespace.Popup ?? maplibregl.Popup;
    const endpoints = [
      { point: points[0], color: "#22c55e", label: labels.startMarker },
      { point: points[points.length - 1], color: "#ef4444", label: labels.endMarker },
    ].map(({ point, color, label }) => {
      const popup = new Popup({ closeButton: false, offset: 12 })
        .setHTML(buildTooltipContent(point, labels, label, timeZone));
      const marker = new Marker({ element: createMarkerElement(color, 14) })
        .setLngLat([point.lng, point.lat]).setPopup(popup).addTo(map as maplibregl.Map);
      const show = () => { popup.setLngLat(marker.getLngLat()).addTo(map as maplibregl.Map); };
      const hide = () => { popup.remove(); };
      marker.getElement().addEventListener("mouseenter", show);
      marker.getElement().addEventListener("mouseleave", hide);
      return { marker, popup };
    });
    return () => { endpoints.forEach(({ marker, popup }) => { popup.remove(); marker.remove(); }); };
  }, [map, namespace, points, labels, timeZone]);

  useEffect(() => {
    if (!map || !namespace) return;
    // Layer-scoped listeners require the layer to exist: `track-hover` is
    // (re)added by the style.load handler, which bumps styleRevision, so
    // this effect re-runs after every style replacement. Registering
    // against a style that is still loading would throw.
    if (!map.getLayer("track-hover")) return;
    const Popup = namespace.Popup ?? maplibregl.Popup;
    const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12 });
    const move = (event: maplibregl.MapLayerMouseEvent) => {
      if (points.length === 0) return;
      let nearest = points[0];
      let minDistance = Infinity;
      for (const point of points) {
        const distance = (point.lat - event.lngLat.lat) ** 2 + (point.lng - event.lngLat.lng) ** 2;
        if (distance < minDistance) { nearest = point; minDistance = distance; }
      }
      popup.setLngLat(event.lngLat).setHTML(buildTooltipContent(nearest, labels, undefined, timeZone)).addTo(map as maplibregl.Map);
    };
    const leave = () => { popup.remove(); };
    map.on("mousemove", "track-hover", move);
    map.on("mouseleave", "track-hover", leave);
    return () => {
      map.off("mousemove", "track-hover", move);
      map.off("mouseleave", "track-hover", leave);
      popup.remove();
    };
  }, [map, namespace, points, labels, styleRevision, timeZone]);

  useEffect(() => {
    if (!map || !namespace || points.length === 0) return;
    const LngLatBounds = namespace.LngLatBounds ?? maplibregl.LngLatBounds;
    const bounds = new LngLatBounds();
    for (const point of points) bounds.extend([point.lng, point.lat]);
    map.fitBounds(bounds, { padding: 40, maxZoom: points.length === 1 ? 15 : 18, duration: 0 });
  }, [map, namespace, points]);

  useEffect(() => {
    if (!map || !namespace || !seekPoint) return;
    const Marker = namespace.Marker ?? maplibregl.Marker;
    const Popup = namespace.Popup ?? maplibregl.Popup;
    const marker = new Marker({
      element: markerType === "arrow" ? createArrowElement() : createMarkerElement("#f97316", 18),
      rotationAlignment: markerType === "arrow" ? "map" : "viewport",
      pitchAlignment: "viewport",
    }).setLngLat([seekPoint.lng, seekPoint.lat]).addTo(map as maplibregl.Map);
    marker.getElement().style.zIndex = "1";
    const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 16 })
      .setLngLat([seekPoint.lng, seekPoint.lat]).addTo(map as maplibregl.Map);
    seekMarkerRef.current = marker;
    seekPopupRef.current = popup;
    return () => {
      popup.remove();
      marker.remove();
      seekMarkerRef.current = null;
      seekPopupRef.current = null;
    };
    // Position and content updates below keep the marker stable during playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, namespace, markerType, !!seekPoint]);

  useEffect(() => {
    if (!map) return;
    const bearing = seekPoint ? resolvePointBearing(seekPoint, seekIndex, points) : 0;
    // MachGL follows the MapLibre convention: bearings are clockwise from north.
    map.setBearing(headingUp ? bearing : 0);
    if (!seekPoint) return;
    const position: [number, number] = [seekPoint.lng, seekPoint.lat];
    seekMarkerRef.current?.setLngLat(position).setRotation(markerType === "arrow" ? bearing : 0);
    seekPopupRef.current?.setLngLat(position).setHTML(buildTooltipContent(seekPoint, labels, undefined, timeZone));
    if (centerOnMarker) map.jumpTo({ center: position });
  }, [map, seekPoint, seekIndex, points, markerType, centerOnMarker, headingUp, labels]);

  // Refresh only the seek popup content when the display zone changes.
  // Kept separate from the seek effect above: re-running that effect
  // would move the camera back to the seek position.
  useEffect(() => {
    if (!seekPoint) return;
    seekPopupRef.current?.setHTML(buildTooltipContent(seekPoint, labels, undefined, timeZone));
  }, [seekPoint, labels, timeZone]);

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
      <label className="absolute top-16 max-[640px]:top-[7.5rem] right-3 z-[400] rounded bg-white dark:bg-gray-800 shadow-md p-2 text-xs text-gray-800 dark:text-gray-100">
        <span className="sr-only">{uiLabels.basemapTitle}</span>
        <select aria-label={uiLabels.basemapTitle} value={basemap}
          onChange={(event) => setBasemap(event.target.value as MachglBasemapId)}
          className="bg-white dark:bg-gray-800 max-w-40">
          <option value="geolonia-basic">{uiLabels.geoloniaBasic}</option>
          <option value="geolonia-gsi">{uiLabels.geoloniaGsi}</option>
          <option value="geolonia-toranomon">{uiLabels.plateau3d}</option>
        </select>
      </label>
      {!GEOLONIA_API_KEY && (
        <div role="note" className="absolute right-3 top-32 max-[640px]:top-[11.5rem] z-[400] max-w-64 rounded bg-amber-50 p-3 text-xs text-amber-800 shadow">
          {uiLabels.machglApiKeyRequired}
        </div>
      )}
      {loadError !== null && (
        <div role="alert" className={`absolute right-3 z-[400] max-w-64 rounded bg-red-50 p-3 text-xs text-red-800 shadow ${GEOLONIA_API_KEY ? "top-32 max-[640px]:top-[11.5rem]" : "top-60 max-[640px]:top-[18.5rem]"}`}>
          {uiLabels.mapLoadError}
          <details className="mt-1"><summary>MachGL</summary>{loadError}</details>
        </div>
      )}
    </div>
  );
}
