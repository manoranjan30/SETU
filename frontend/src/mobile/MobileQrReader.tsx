import { useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import jsQR from "jsqr";

export default function MobileQrReader({ onValue }: { onValue: (value: string) => void }) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const onResult = useRef(onValue);
  useEffect(() => { onResult.current = onValue; }, [onValue]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let stream: MediaStream | undefined;
    let timer = 0;
    const preview = video.current;
    const canvas = document.createElement("canvas");
    const read = () => {
      if (!live || !preview) return;
      if (preview.videoWidth && preview.readyState >= 2) {
        const code = decode(canvas, preview, preview.videoWidth, preview.videoHeight);
        if (code) { setActive(false); onResult.current(code); return; }
      }
      timer = window.setTimeout(read, 200);
    };
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then(async (media) => {
        if (!live || !preview) { media.getTracks().forEach((track) => track.stop()); return; }
        stream = media; preview.srcObject = media; await preview.play(); read();
      }).catch(() => {
        if (live) { setError("Camera unavailable. Choose a QR image or paste the token."); setActive(false); }
      });
    return () => { live = false; window.clearTimeout(timer); stream?.getTracks().forEach((track) => track.stop()); };
  }, [active]);
  return <section className="mobile-card mobile-card-pad mobile-stack">
    <h3 className="mobile-title">Scan QR</h3>
    {active && <video ref={video} className="mobile-quality-preview" muted playsInline aria-label="QR camera preview" />}
    <div className="mobile-action-row">
      {window.isSecureContext && <button type="button" className="mobile-button secondary" onClick={() => { setError(""); setActive(!active); }}><Camera size={16} /> {active ? "Stop camera" : "Open camera"}</button>}
      <label className="mobile-button secondary">Choose QR image<input hidden type="file" accept="image/*" onChange={async (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setError(""); setActive(false);
        try {
          const bitmap = await createImageBitmap(file);
          try {
            const value = decode(document.createElement("canvas"), bitmap, bitmap.width, bitmap.height, 1800);
            if (value) onResult.current(value);
            else setError("No QR found in that image.");
          } finally { bitmap.close(); }
        } catch { setError("Unable to read that image."); }
      }} /></label>
    </div>
    {error && <p className="mobile-chip danger" role="alert">{error}</p>}
  </section>;
}

function decode(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number, limit = 800) {
  const scale = Math.min(1, limit / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(image.data, image.width, image.height)?.data || null;
}
