"use client";

import { useEffect, useRef, useState } from "react";
import type { Texts } from "./texts";

// The photo a rider must take to finish an order, with the location of the phone at that moment.
// The camera opens inside the page, and there is no way to pick a file: an old photo from the gallery proves nothing.
// Browsers give the camera and the location only to an https page (or localhost).

// A finished proof, ready to send: the photo, and where and when it was taken.
// It exists only once both the photo and the location are there, so the form can't be sent with one of them missing.
// deviceTime is the clock of the phone, which can be wrong: the server saves its own time too.
export type Shot = {
  photo: Blob;
  location: { lat: number; lng: number; accuracyM: number; deviceTime: string };
};

type Taken = { photo: Blob; url: string; deviceTime: string };
type Problem = "camera" | "location" | null;

const MAX_SIDE = 1280; // enough to recognise a door, and small enough for a slow connection

// The camera's picture as a JPEG. Drawing it again also leaves out anything the phone hides in its own photos.
function grab(video: HTMLVideoElement): Promise<Blob | null> {
  const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
}

const locate = () =>
  new Promise<GeolocationCoordinates>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(({ coords }) => resolve(coords), reject, {
      enableHighAccuracy: true,
      timeout: 20_000,
      maximumAge: 0, // where the phone is now, not where it was
    });
  });

const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

type Props = { t: Texts; hint: string; disabled: boolean; onShot: (shot: Shot | null) => void };

export function ProofCamera({ t, hint, disabled, onShot }: Props) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [located, setLocated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const video = useRef<HTMLVideoElement>(null);
  const gone = useRef(false); // the rider went back while the camera or the GPS was still starting

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  // Shows the camera, and turns it off when it is replaced or the rider goes back
  useEffect(() => {
    if (!stream) return;
    if (video.current) video.current.srcObject = stream;
    // The phone took the camera away (a call, the screen was locked): offer to open it again
    const ended = () => setStream(null);
    stream.getVideoTracks()[0]?.addEventListener("ended", ended);
    return () => {
      stream.getVideoTracks()[0]?.removeEventListener("ended", ended);
      stop(stream);
    };
  }, [stream]);

  useEffect(() => {
    if (!taken) return;
    return () => URL.revokeObjectURL(taken.url);
  }, [taken]);

  async function open() {
    setBusy(true);
    setProblem(null);
    setTaken(null);
    setLocated(false);
    onShot(null);
    try {
      const opened = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 1280 } },
        audio: false,
      });
      if (gone.current) return stop(opened);
      setStream(opened);
    } catch {
      setProblem("camera"); // refused, no camera, or not an https page
    }
    setBusy(false);
  }

  async function addLocation({ photo, deviceTime }: Taken) {
    setBusy(true);
    setProblem(null);
    try {
      const { latitude, longitude, accuracy } = await locate();
      if (gone.current) return;
      onShot({ photo, location: { lat: latitude, lng: longitude, accuracyM: accuracy, deviceTime } });
      setLocated(true);
    } catch {
      setProblem("location");
    }
    setBusy(false);
  }

  async function take() {
    if (!video.current?.videoWidth) return; // the camera has no picture yet
    setBusy(true);
    const deviceTime = new Date().toISOString();
    const photo = await grab(video.current);
    if (gone.current) return;
    setStream(null);
    if (!photo) {
      setProblem("camera");
      return setBusy(false);
    }
    const shot = { photo, url: URL.createObjectURL(photo), deviceTime };
    setTaken(shot);
    await addLocation(shot);
  }

  return (
    <section className="space-y-3">
      <h2 className="font-medium">{t.photoTitle}</h2>
      <p className="text-sm text-zinc-600">{hint}</p>
      {stream && (
        <video ref={video} autoPlay playsInline muted className="max-h-[60vh] w-full rounded-lg bg-black object-contain" />
      )}
      {taken && (
        // A picture that is only in the phone's memory: next/image has nothing to do for it
        // eslint-disable-next-line @next/next/no-img-element
        <img src={taken.url} alt={t.photoTitle} className="max-h-[60vh] w-full rounded-lg bg-black object-contain" />
      )}
      <p role="status" className={located ? "font-medium text-emerald-800" : "text-zinc-600"}>
        {located ? t.photoReady : taken && busy ? t.locating : null}
      </p>
      {problem && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">
          {problem === "camera" ? t.cameraFailed : t.gpsFailed}
        </p>
      )}
      {stream ? (
        <button type="button" disabled={busy || disabled} onClick={() => void take()} className={BUTTON}>
          {t.takePhoto}
        </button>
      ) : (
        <>
          {taken && problem === "location" && (
            <button type="button" disabled={busy || disabled} onClick={() => void addLocation(taken)} className={BUTTON}>
              {t.gpsRetry}
            </button>
          )}
          <button type="button" disabled={busy || disabled} onClick={() => void open()} className={BUTTON}>
            {taken ? t.photoAgain : t.openCamera}
          </button>
        </>
      )}
    </section>
  );
}

const BUTTON =
  "min-h-12 w-full rounded-lg border border-emerald-700 bg-white px-5 font-bold text-emerald-800 disabled:opacity-60";
