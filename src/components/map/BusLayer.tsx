// Live bus layer: smooth interpolated marker movement + heading rotation,
// rendered with Leaflet markers + glow dots.
import { useEffect, useRef } from "react";
import * as L from "leaflet";
import type { BusLocation } from "@/lib/types";
import { busIcon } from "./icons";

interface AnimatedPos {
  lat: number;
  lng: number;
  heading: number;
  offline: boolean;
  lastSeen: number;
}

interface BusMarkerSet {
  marker: L.Marker;
  glow: L.CircleMarker;
  rotEl: HTMLElement | null;
  markerEl: HTMLElement | null;
  occupancy: string | null;
  posSet: boolean; // true once the marker's initial position has been set
}

/** Glow colour the marker halo by driver-reported fullness. */
function glowColor(occupancy: string | null | undefined): string {
  switch (occupancy) {
    case "full":
      return "#dc2626";
    case "busy":
      return "#f59e0b";
    case "low":
      return "#10b981";
    default:
      return "#107C41";
  }
}

interface BusLayerProps {
  map: L.Map;
  locations: Record<string, BusLocation>;
  offline: Record<string, boolean>;
}

function lerpAngle(from: number, to: number, t: number) {
  let diff = ((to - from + 540) % 360) - 180;
  return from + diff * t;
}

export function BusLayer({ map, locations, offline }: BusLayerProps) {
  const positionsRef = useRef<Record<string, AnimatedPos>>({});
  const markersRef = useRef<Record<string, BusMarkerSet>>({});
  const targetsRef = useRef(locations);
  const offlineRef = useRef(offline);

  useEffect(() => {
    targetsRef.current = locations;
    offlineRef.current = offline;
  }, [locations, offline]);

  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    let cancelled = false;
    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      if (cancelled) return;

      // Bail out if the Leaflet map was torn down underneath us (2D⇄3D swap)
      // — calling setLatLng on a detached marker throws on `_leaflet_pos`.
      if ((map as L.Map & { _removed?: boolean })._removed) {
        cancelled = true;
        return;
      }

      const dt = Math.min((now - last) / 1000, 0.5);
      last = now;
      const positions = positionsRef.current;
      const markers = markersRef.current;
      const targets = targetsRef.current;
      const off = offlineRef.current;

      // Interpolate positions toward their targets.
      for (const [id, pos] of Object.entries(positions)) {
        const target = targets[id];
        if (!target) {
          if (now - pos.lastSeen > 120_000) delete positions[id];
          continue;
        }
        const t = Math.min(dt / 1.1, 1);
        pos.lat += (target.lat - pos.lat) * t;
        pos.lng += (target.lng - pos.lng) * t;
        pos.heading = lerpAngle(pos.heading, target.heading ?? 0, t);
        pos.offline = off[id] ?? false;
        pos.lastSeen = now;
      }

      // Spawn new positions + markers, prune vanished ones.
      for (const [id, loc] of Object.entries(targets)) {
        if (!loc) continue;
        if (!positions[id]) {
          positions[id] = {
            lat: loc.lat,
            lng: loc.lng,
            heading: loc.heading ?? 0,
            offline: off[id] ?? false,
            lastSeen: now,
          };
        }
        if (!markers[id]) {
          const glow = L.circleMarker([loc.lat, loc.lng], {
            radius: 18,
            color: "#107C41",
            weight: 0,
            fillColor: "#107C41",
            fillOpacity: 0.18,
            interactive: false,
            className: "sd-bus-glow",
          }).addTo(group);
          const marker = L.marker([loc.lat, loc.lng], {
            icon: busIcon(off[id] ?? false),
            interactive: false,
            keyboard: false,
            title: "",
          }).addTo(group);
          markers[id] = {
            marker,
            glow,
            markerEl: marker.getElement() ?? null,
            rotEl: marker.getElement()?.querySelector<HTMLElement>("[data-bus-rotate]") ?? null,
            occupancy: loc.occupancy ?? null,
            posSet: false,
          };
        }
      }
      for (const [id, m] of Object.entries(markers)) {
        const pos = positions[id];
        if (!pos) {
          try { m.marker.remove(); } catch { /* ignore */ }
          try { m.glow.remove(); } catch { /* ignore */ }
          delete markers[id];
          continue;
        }
        // Skip if marker is no longer attached to a map
        if (!(m.marker as unknown as { _map?: L.Map })._map) {
          delete markers[id];
          delete positions[id];
          continue;
        }

        // Only attempt setLatLng once Leaflet has fully initialized the marker's
        // DOM position (indicated by _leaflet_pos being set on the icon element).
        // This prevents the "Cannot read _leaflet_pos" crash on first frames.
        if (m.posSet) {
          const iconEl = m.marker.getElement();
          if (iconEl && !(iconEl as HTMLElement & { _leaflet_pos?: unknown })._leaflet_pos) {
            continue;
          }
        }

        try {
          m.marker.setLatLng([pos.lat, pos.lng]);
          m.glow.setLatLng([pos.lat, pos.lng]);
          m.posSet = true;
        } catch {
          // If setLatLng fails, remove the marker so the next spawn cycle
          // recreates it cleanly. This handles the edge case where Leaflet's
          // internal state gets out of sync (e.g. 2D/3D map switch).
          m.posSet = false;
          try { m.marker.remove(); } catch { /* ignore */ }
          try { m.glow.remove(); } catch { /* ignore */ }
          delete markers[id];
          delete positions[id];
          continue;
        }
        // Repaint the halo when the driver changes the fullness value.
        const occ = targets[id]?.occupancy ?? null;
        if (occ !== m.occupancy) {
          m.occupancy = occ;
          const color = glowColor(occ);
          m.glow.setStyle({ color, fillColor: color });
        }
        // Elements are available once the marker is on the map; re-query in
        // case they were not ready on first spawn.
        if (!m.markerEl) m.markerEl = m.marker.getElement() ?? null;
        if (!m.rotEl && m.markerEl) {
          m.rotEl = m.markerEl.querySelector<HTMLElement>("[data-bus-rotate]") ?? null;
        }
        if (m.rotEl) m.rotEl.style.transform = `rotate(${pos.heading}deg)`;
        if (m.markerEl) m.markerEl.style.opacity = pos.offline ? "0.45" : "1";
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      // Guard against the map having been removed already (e.g. the 2D⇄3D
      // swap) — touching a detached Leaflet map can throw on `_leaflet_pos`.
      try {
        if (map && !(map as L.Map & { _removed?: boolean })._removed) {
          group.clearLayers();
          map.removeLayer(group);
        }
      } catch {
        /* ignore — map already torn down */
      }
      markersRef.current = {};
      positionsRef.current = {};
    };
  }, [map]);

  return null;
}
