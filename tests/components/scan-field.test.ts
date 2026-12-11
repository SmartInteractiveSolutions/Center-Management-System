import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserMultiFormatReader } from "@zxing/browser";
import {
  CAMERA_STORAGE_KEY,
  CameraNotice,
  cameraProblem,
  openCameraScan,
  type CameraEnv,
} from "@/components/scan/CameraScanner";
import { ScanField, submitOnEnter } from "@/components/scan/ScanField";
import { I18nProvider } from "@/i18n/I18nProvider";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

// The camera library is browser-only; every test drives a stand-in reader.
vi.mock("@zxing/browser", () => ({
  BrowserMultiFormatReader: vi.fn(),
  BrowserCodeReader: { listVideoInputDevices: vi.fn(async () => []) },
}));

const DICTS = { ar, en } as const;
/** The markup with the quote entities read back, so dictionary text compares as written. */
const render = (el: ReactElement, locale: keyof typeof DICTS = "en") =>
  renderToStaticMarkup(
    createElement(I18nProvider, { locale, t: DICTS[locale].client } as ComponentProps<typeof I18nProvider>, el),
  )
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

/** A key press on the scan input, as React hands it over. */
function keyDown(key: string, value: string, isComposing = false) {
  const input = { value };
  const preventDefault = vi.fn();
  return { event: { key, currentTarget: input, preventDefault, nativeEvent: { isComposing } }, input, preventDefault };
}

/** A fake reader: `decodeFromConstraints` resolves to controls, or rejects with `error`. */
function fakeReader(error?: unknown) {
  const controls = { stop: vi.fn() };
  let callback: ((result: { getText(): string } | undefined, err: unknown, c: typeof controls) => void) | undefined;
  const decodeFromConstraints = vi.fn(async (_c: MediaStreamConstraints, _v: unknown, cb: typeof callback) => {
    if (error) throw error;
    callback = cb;
    return controls;
  });
  const ctor = vi.mocked(BrowserMultiFormatReader);
  ctor.mockImplementation(function () {
    return { decodeFromConstraints } as unknown as BrowserMultiFormatReader;
  });
  return { controls, decodeFromConstraints, decode: (text: string) => callback?.({ getText: () => text }, undefined, controls) };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

const env = (storage = memoryStorage()): CameraEnv => ({ storage, hasCamera: true });
const video = {} as HTMLVideoElement;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.mocked(BrowserMultiFormatReader).mockReset();
});

describe("ScanField", () => {
  it("ScanField calls onCode with the typed text on Enter and clears", () => {
    const onCode = vi.fn();
    const { event, input, preventDefault } = keyDown("Enter", " ة-000123 ");
    submitOnEnter(event, onCode);
    // The raw text: normalising (Arabic layout, case, hyphen) is the server's job.
    expect(onCode).toHaveBeenCalledExactlyOnceWith(" ة-000123 ");
    expect(input.value).toBe("");
    // Inside a form, Enter must not also submit it.
    expect(preventDefault).toHaveBeenCalled();
  });

  it("ignores other keys, an empty Enter and Enter while composing", () => {
    const onCode = vi.fn();
    const other = keyDown("a", "M-0001");
    submitOnEnter(other.event, onCode);
    expect(other.input.value).toBe("M-0001");

    const blank = keyDown("Enter", "   ");
    submitOnEnter(blank.event, onCode);
    expect(blank.preventDefault).toHaveBeenCalled();

    const composing = keyDown("Enter", "M-000123", true);
    submitOnEnter(composing.event, onCode);
    expect(composing.input.value).toBe("M-000123");
    expect(onCode).not.toHaveBeenCalled();
  });

  it("renders the labelled input, focused when asked, and a camera button named from the dictionary", () => {
    for (const locale of ["ar", "en"] as const) {
      const t = DICTS[locale].client.scan;
      const html = render(createElement(ScanField, { onCode: () => {}, label: "Card", autoFocus: true }), locale);
      expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>Card<\/label>/);
      const id = /<label[^>]*for="([^"]+)"/.exec(html)![1];
      expect(html).toMatch(new RegExp(`<input[^>]*id="${id}"[^>]*autofocus`, "i"));
      expect(html).toContain(`aria-label="${t.camera}"`);
      expect(html).toContain(`aria-label="${t.submit}"`);
      // Both buttons are plain buttons, so a scan field inside a form never submits it.
      expect(html).not.toContain('type="submit"');
    }
  });
});

describe("CameraScanner", () => {
  it("ScanField shows cameraDenied when getUserMedia rejects with NotAllowedError", async () => {
    fakeReader(new DOMException("Permission denied", "NotAllowedError"));
    const onCode = vi.fn();
    const onProblem = vi.fn();
    openCameraScan(video, { onCode, onProblem }, env());
    await vi.waitFor(() => expect(onProblem).toHaveBeenCalled());
    expect(onProblem).toHaveBeenCalledExactlyOnceWith("denied");
    expect(onCode).not.toHaveBeenCalled();

    for (const locale of ["ar", "en"] as const) {
      const t = DICTS[locale].client.scan;
      const html = render(createElement(CameraNotice, { problem: "denied" }), locale);
      expect(html).toContain(t.cameraDenied);
      expect(html).toContain('role="alert"');
    }
    expect(render(createElement(CameraNotice, { problem: "missing" }))).toContain(en.client.scan.cameraMissing);
  });

  it("the camera hints list CODE_128 only", async () => {
    // The card's QRs (sign-in, links) must never read as an ID: only the front's barcode is scanned.
    const reader = fakeReader();
    openCameraScan(video, { onCode: vi.fn(), onProblem: vi.fn() }, env());
    await vi.waitFor(() => expect(reader.decodeFromConstraints).toHaveBeenCalled());
    const hints = vi.mocked(BrowserMultiFormatReader).mock.calls[0][0] as Map<DecodeHintType, unknown>;
    expect(hints.get(DecodeHintType.POSSIBLE_FORMATS)).toEqual([BarcodeFormat.CODE_128]);
    // And the hint by the camera says so: the barcode on the card, no QR.
    for (const dict of [ar, en]) expect(dict.client.scan.cameraHint).not.toMatch(/QR/);
    expect(en.client.scan.cameraHint).toBe("Point the camera at the barcode on the card.");
    expect(ar.client.scan.cameraHint).toBe("وجّه الكاميرا على الباركود اللي على الكارت.");
    expect(reader.decodeFromConstraints).toHaveBeenCalledWith(
      { video: { facingMode: "environment" }, audio: false },
      video,
      expect.any(Function),
    );
  });

  it("uses the remembered camera, and remembers a chosen one", async () => {
    const storage = memoryStorage({ [CAMERA_STORAGE_KEY]: "front-cam" });
    const reader = fakeReader();
    openCameraScan(video, { onCode: vi.fn(), onProblem: vi.fn() }, env(storage));
    await vi.waitFor(() => expect(reader.decodeFromConstraints).toHaveBeenCalledTimes(1));
    expect(reader.decodeFromConstraints.mock.calls[0][0]).toEqual({
      video: { deviceId: { exact: "front-cam" } },
      audio: false,
    });

    openCameraScan(video, { deviceId: "back-cam", onCode: vi.fn(), onProblem: vi.fn() }, env(storage));
    await vi.waitFor(() => expect(reader.decodeFromConstraints).toHaveBeenCalledTimes(2));
    expect(reader.decodeFromConstraints.mock.calls[1][0]).toEqual({ video: { deviceId: { exact: "back-cam" } }, audio: false });
    expect(storage.map.get(CAMERA_STORAGE_KEY)).toBe("back-cam");
  });

  it("a remembered camera that is gone falls back to the back camera and is forgotten", async () => {
    const storage = memoryStorage({ [CAMERA_STORAGE_KEY]: "unplugged" });
    const controls = { stop: vi.fn() };
    const decodeFromConstraints = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("gone", "OverconstrainedError"))
      .mockResolvedValueOnce(controls);
    vi.mocked(BrowserMultiFormatReader).mockImplementation(function () {
      return { decodeFromConstraints } as unknown as BrowserMultiFormatReader;
    });
    const onProblem = vi.fn();
    openCameraScan(video, { onCode: vi.fn(), onProblem }, env(storage));
    await vi.waitFor(() => expect(decodeFromConstraints).toHaveBeenCalledTimes(2));
    await flush();
    expect(decodeFromConstraints.mock.calls[1][0]).toEqual({ video: { facingMode: "environment" }, audio: false });
    expect(storage.map.has(CAMERA_STORAGE_KEY)).toBe(false);
    expect(onProblem).not.toHaveBeenCalled();
  });

  it("the first read calls onCode once and stops the camera", async () => {
    const reader = fakeReader();
    const onCode = vi.fn();
    openCameraScan(video, { onCode, onProblem: vi.fn() }, env());
    await vi.waitFor(() => expect(reader.decodeFromConstraints).toHaveBeenCalled());
    await flush();
    reader.decode("M-000123");
    reader.decode("M-000124");
    expect(onCode).toHaveBeenCalledExactlyOnceWith("M-000123");
    expect(reader.controls.stop).toHaveBeenCalled();
  });

  it("stopping (close or unmount) stops the stream, even while the camera is still starting", async () => {
    const controls = { stop: vi.fn() };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const decodeFromConstraints = vi.fn(async () => {
      await gate;
      return controls;
    });
    vi.mocked(BrowserMultiFormatReader).mockImplementation(function () {
      return { decodeFromConstraints } as unknown as BrowserMultiFormatReader;
    });
    const onStarted = vi.fn();
    const stop = openCameraScan(video, { onCode: vi.fn(), onProblem: vi.fn(), onStarted }, env());
    await vi.waitFor(() => expect(decodeFromConstraints).toHaveBeenCalled());
    stop();
    release();
    await vi.waitFor(() => expect(controls.stop).toHaveBeenCalled());
    expect(onStarted).not.toHaveBeenCalled();

    // Stopped after starting: the stream stops, and a read that still arrives is ignored.
    const onCode = vi.fn();
    const r2 = fakeReader();
    const stop2 = openCameraScan(video, { onCode, onProblem: vi.fn() }, env());
    await vi.waitFor(() => expect(r2.decodeFromConstraints).toHaveBeenCalled());
    await flush();
    stop2();
    expect(r2.controls.stop).toHaveBeenCalled();
    r2.decode("M-000123");
    expect(onCode).not.toHaveBeenCalled();
  });

  it("no camera, or no camera API, is cameraMissing; anything else is cameraFailed", async () => {
    const onProblem = vi.fn();
    openCameraScan(video, { onCode: vi.fn(), onProblem }, { storage: memoryStorage(), hasCamera: false });
    await vi.waitFor(() => expect(onProblem).toHaveBeenCalled());
    expect(onProblem).toHaveBeenCalledWith("missing");
    expect(BrowserMultiFormatReader).not.toHaveBeenCalled();

    expect(cameraProblem(new DOMException("x", "NotAllowedError"))).toBe("denied");
    expect(cameraProblem(new DOMException("x", "SecurityError"))).toBe("denied");
    expect(cameraProblem(new DOMException("x", "NotFoundError"))).toBe("missing");
    expect(cameraProblem(new DOMException("x", "OverconstrainedError"))).toBe("missing");
    expect(cameraProblem(new DOMException("x", "NotReadableError"))).toBe("failed");
    expect(cameraProblem(new Error("x"))).toBe("failed");
  });
});
