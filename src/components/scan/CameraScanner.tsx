"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { IScannerControls } from "@zxing/browser";
import { Loader2Icon } from "lucide-react";
import { selectClass } from "@/components/forms/FormField";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n/I18nProvider";
import { interpolate } from "@/i18n/interpolate";

// The in-page camera (spec §5 "Scanning"): reads the Code 128 on the front of a student card.
// Only Code 128: the back's QRs (sign-in, links) must never be taken for an ID.
// The barcode library is loaded only when the camera opens, so a scan field stays light.

/** Where the chosen camera is remembered, per device. */
export const CAMERA_STORAGE_KEY = "saqr-scan-camera";

/** Why the camera can't be used: permission refused, no camera, or anything else. */
export type CameraProblem = "denied" | "missing" | "failed";

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What the camera needs from the browser; tests pass their own. */
export type CameraEnv = { storage: KeyValueStore | null; hasCamera: boolean };

function browserCameraEnv(): CameraEnv {
  let storage: KeyValueStore | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Storage can be blocked (private mode, policies); the camera still works, unremembered.
  }
  return { storage, hasCamera: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia };
}

const errorName = (err: unknown): string =>
  typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";

/** Errors that mean the asked-for camera isn't there. */
const MISSING = new Set(["NotFoundError", "DevicesNotFoundError", "OverconstrainedError", "ConstraintNotSatisfiedError"]);

/** A `getUserMedia` failure as what the person is told. */
export function cameraProblem(err: unknown): CameraProblem {
  const name = errorName(err);
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") return "denied";
  if (MISSING.has(name)) return "missing";
  return "failed";
}

function stored(storage: KeyValueStore | null): string | null {
  try {
    return storage?.getItem(CAMERA_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function store(storage: KeyValueStore | null, deviceId: string | null): void {
  try {
    if (deviceId) storage?.setItem(CAMERA_STORAGE_KEY, deviceId);
    else storage?.removeItem(CAMERA_STORAGE_KEY);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

/**
 * Opens the camera into `video` and reads Code 128 only. The back camera is the
 * default; `deviceId` (a camera picked from the list) is used and remembered, otherwise the
 * remembered one is used, and one that's gone falls back to the back camera and is forgotten.
 * The first read stops the camera and calls `onCode` once; a refused or missing camera calls
 * `onProblem` and nothing else. Returns `stop`, which always releases the stream, even when
 * it comes before the camera has started.
 */
export function openCameraScan(
  video: HTMLVideoElement,
  handlers: {
    deviceId?: string;
    onCode: (text: string) => void;
    onProblem: (problem: CameraProblem) => void;
    onStarted?: () => void;
  },
  env: CameraEnv = browserCameraEnv(),
): () => void {
  let stopped = false;
  let read = false;
  let controls: IScannerControls | null = null;
  const stop = () => {
    stopped = true;
    controls?.stop();
  };

  void (async () => {
    if (!env.hasCamera) {
      handlers.onProblem("missing");
      return;
    }
    if (handlers.deviceId) store(env.storage, handlers.deviceId);
    const chosen = handlers.deviceId ?? stored(env.storage);
    try {
      const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
        import("@zxing/browser"),
        import("@zxing/library"),
      ]);
      if (stopped) return;
      const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_128]]]);
      // A tenth of a second between tries, so a card in view reads well inside a second.
      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 100 });
      const start = (id: string | null) =>
        reader.decodeFromConstraints(
          { video: id ? { deviceId: { exact: id } } : { facingMode: "environment" }, audio: false },
          video,
          (result, _err, c) => {
            if (!result || read || stopped) return;
            read = true;
            c.stop();
            handlers.onCode(result.getText());
          },
        );

      let started: IScannerControls;
      try {
        started = await start(chosen);
      } catch (err) {
        if (!chosen || !MISSING.has(errorName(err)) || stopped) throw err;
        store(env.storage, null);
        started = await start(null);
      }
      controls = started;
      if (stopped || read) {
        started.stop();
        return;
      }
      handlers.onStarted?.();
    } catch (err) {
      if (!stopped) handlers.onProblem(cameraProblem(err));
    }
  })();

  return stop;
}

/** The plain message for a camera that can't be used; the scan field stays usable by typing. */
export function CameraNotice({ problem }: { problem: CameraProblem }) {
  const { t } = useI18n();
  const text = { denied: t.scan.cameraDenied, missing: t.scan.cameraMissing, failed: t.scan.cameraFailed }[problem];
  return (
    <p role="alert" className="rounded-lg bg-muted p-3 text-sm">
      {text}
    </p>
  );
}

type Camera = { deviceId: string; label: string };

async function listCameras(): Promise<Camera[]> {
  try {
    const { BrowserCodeReader } = await import("@zxing/browser");
    const devices = await BrowserCodeReader.listVideoInputDevices();
    return devices.filter((d) => d.deviceId).map((d) => ({ deviceId: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

/**
 * The camera view inside the scan field's popup. On the first read it calls `onCode(text)`
 * and then `onClose`. With more than one camera, a picker switches between them; the choice
 * is remembered on this device. The stream stops on close and on unmount.
 */
export function CameraScanner({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const s = t.scan;
  const uid = useId();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [deviceId, setDeviceId] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<"starting" | "scanning" | CameraProblem>("starting");
  const [cameras, setCameras] = useState<Camera[]>([]);

  const handleCode = useEffectEvent((text: string) => {
    onCode(text);
    onClose();
  });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    return openCameraScan(video, {
      deviceId,
      onCode: (text) => handleCode(text),
      onProblem: setStatus,
      onStarted: () => {
        setStatus("scanning");
        void listCameras().then(setCameras);
      },
    });
  }, [deviceId]);

  const problem = status === "denied" || status === "missing" || status === "failed" ? status : null;
  const current = deviceId ?? (typeof window === "undefined" ? null : stored(browserCameraEnv().storage));

  return (
    <div className="grid gap-3">
      {problem && <CameraNotice problem={problem} />}
      <div className={problem ? "hidden" : "relative overflow-hidden rounded-lg bg-black"}>
        <video ref={videoRef} muted playsInline aria-label={s.cameraVideo} className="aspect-video w-full object-cover" />
        {status === "starting" && (
          <p role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white">
            <Loader2Icon aria-hidden className="size-4 animate-spin" />
            {s.cameraStarting}
          </p>
        )}
      </div>
      {cameras.length > 1 && !problem && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-camera`}>{s.cameraChoice}</Label>
          <select
            id={`${uid}-camera`}
            className={selectClass}
            value={current && cameras.some((c) => c.deviceId === current) ? current : ""}
            onChange={(e) => {
              if (!e.target.value) return;
              setStatus("starting");
              setDeviceId(e.target.value);
            }}
          >
            {!current && <option value="" />}
            {cameras.map((c, i) => (
              <option key={c.deviceId} value={c.deviceId}>
                {c.label || interpolate(s.cameraNumbered, { n: i + 1 })}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
