"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Texts } from "./texts";

// A map where the client puts one pin. Leaflet needs the browser, so order-form.tsx loads this file
// with ssr: false. The map pictures come from OpenStreetMap.

export type Point = { lat: number; lng: number };

const BEIRUT: Point = { lat: 33.8886, lng: 35.4955 };

// Drawn here, because Leaflet's own marker pictures are not found after bundling
const pinIcon = L.divIcon({
  className: "",
  iconSize: [32, 42],
  iconAnchor: [16, 41], // the tip of the pin is the chosen point
  html: `<svg width="32" height="42" viewBox="0 0 32 42"><path d="M16 1C7.7 1 1 7.6 1 15.8 1 27 16 41 16 41s15-14 15-25.2C31 7.6 24.3 1 16 1z" fill="#047857" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5.5" fill="#fff"/></svg>`,
});

export default function MapPicker({
  value,
  onChange,
  t,
}: {
  value: Point | null;
  onChange: (point: Point) => void;
  t: Texts;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const start = useRef(value); // where the map opens; later moves come from the effect below
  const [gps, setGps] = useState<"idle" | "locating" | "failed">("idle");

  // The map is made once, so its events read the newest onChange from here
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current).setView(start.current ?? BEIRUT, start.current ? 17 : 13);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m);
    m.on("click", (e) => {
      const { lat, lng } = e.latlng.wrap(); // wrap: keeps lng between -180 and 180
      change.current({ lat, lng });
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      marker.current = null;
    };
  }, []);

  // Keeps the pin where the form says it is
  useEffect(() => {
    if (!map.current || !value) return;
    if (marker.current) {
      marker.current.setLatLng(value);
      return;
    }
    const pin = L.marker(value, { icon: pinIcon, draggable: true }).addTo(map.current);
    pin.on("dragend", () => {
      const { lat, lng } = pin.getLatLng().wrap();
      change.current({ lat, lng });
    });
    marker.current = pin;
  }, [value]);

  function goToMyLocation() {
    if (!navigator.geolocation) return setGps("failed");
    setGps("locating");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!map.current) return; // the client went to another step meanwhile
        const point = { lat: coords.latitude, lng: coords.longitude };
        setGps("idle");
        change.current(point);
        map.current.setView(point, 17);
      },
      () => setGps("failed"),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  return (
    <div>
      <p className="mb-2 text-sm text-zinc-600">{t.tapMap}</p>
      {/* dir ltr: Leaflet places its tiles from the left. isolate: its z-indexes stay inside the map */}
      <div ref={box} dir="ltr" className="isolate h-[45vh] min-h-64 w-full rounded-xl border border-zinc-300" />
      <button
        type="button"
        onClick={goToMyLocation}
        disabled={gps === "locating"}
        className="mt-2 min-h-11 w-full rounded-lg border border-emerald-700 px-4 font-medium text-emerald-800 disabled:opacity-60"
      >
        {gps === "locating" ? t.locating : t.myLocation}
      </button>
      {gps === "failed" && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {t.locationFailed}
        </p>
      )}
    </div>
  );
}
