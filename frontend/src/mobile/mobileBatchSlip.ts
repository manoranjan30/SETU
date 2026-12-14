import { createWorker, OEM } from "tesseract.js";
import workerUrl from "tesseract.js/dist/worker.min.js?url";
import coreUrl from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import englishUrl from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";

export async function readBatchSlip(image: File, onProgress: (progress: number) => void) {
  const absolute = (url: string) => new URL(url, window.location.href).href;
  // Tesseract constructs a fixed language filename; Vite emits it with a content hash.
  const loader = URL.createObjectURL(new Blob([`
    const originalFetch = self.fetch.bind(self);
    self.fetch = (url, options) => originalFetch(
      url === ${JSON.stringify(window.location.origin + "/setu-ocr/eng.traineddata.gz")} ? ${JSON.stringify(absolute(englishUrl))} : url, options
    ).then((response) => {
      if (response.status === 204) throw new Error("OCR asset returned no data.");
      return response;
    });
    importScripts(${JSON.stringify(absolute(workerUrl))});
  `], { type: "application/javascript" }));
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  let cancelled = false;
  let timer = 0;
  try {
    let onError: (error: unknown) => void = () => undefined;
    const failure = new Promise<never>((_, reject) => {
      onError = reject;
      timer = window.setTimeout(() => reject(new Error("OCR timed out.")), 60000);
    });
    const ready = createWorker("eng", OEM.LSTM_ONLY, {
      workerPath: loader, workerBlobURL: false, corePath: absolute(coreUrl),
      langPath: window.location.origin + "/setu-ocr", errorHandler: onError,
      logger: (event) => { if (!cancelled && event.status === "recognizing text") onProgress(event.progress); },
    }).then((instance) => {
      if (cancelled) void instance.terminate();
      else worker = instance;
      return instance;
    });
    worker = await Promise.race([ready, failure]);
    return (await Promise.race([worker.recognize(image), failure])).data.text;
  } finally {
    cancelled = true;
    window.clearTimeout(timer);
    void worker?.terminate();
    URL.revokeObjectURL(loader);
  }
}

const numeric = "([0-9][0-9OolI]*(?:[.,][0-9OolI]+)?)";
const extraction = [
  ["truckNo", "TRUCK_NO", ["Truck No", "Vehicle No", "TM No"], "([A-Z0-9][A-Z0-9 -]{3,18})"],
  ["deliveryChallanNo", "DELIVERY_CHALLAN_NO", ["Delivery Challan No", "Challan No", "DC No", "Ticket No"], "([A-Z0-9][A-Z0-9/-]*)"],
  ["mixIdOrGrade", "MIX_GRADE", ["Grade of Concrete", "Concrete Grade", "Grade", "Mix ID"], "([A-Z0-9][A-Z0-9/-]*)"],
  ["quantityM3", "QUANTITY_M3", ["Quantity of this sheet", "Quantity", "Qty", "Volume"], numeric],
  ["slumpMm", "SLUMP_MM", ["Target Slump", "Slump"], numeric],
  ["batchStartTime", "BATCH_START_TIME", ["Batch Start Time", "Batching Time", "Batch Time"], "([0-2]?\\d:[0-5]\\d)"],
  ["supplierName", "SUPPLIER_NAME", ["Supplier Name", "Supplier", "Ready Mix Plant"], "([^\\r\\n]{2,80})"],
] as const;

export function extractBatchSlip(raw: string, aliases: Record<string, string[]> = {}) {
  const out: Record<string, string | number> = {};
  for (const [key, apiKey, builtIn, shape] of extraction) {
    const labels = [...(aliases[apiKey] || []), ...builtIn].sort((a, b) => b.length - a.length);
    const group = labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").trim().replace(/\s+/g, "\\s+")).filter(Boolean).join("|");
    const match = raw.match(new RegExp(`(?:^|\\b)(?:${group})[\\t .:#=-]*(?:\\r?\\n[ \\t]*)?${shape}`, "im"));
    let value = match?.[1]?.trim();
    if (!value && key === "mixIdOrGrade") value = raw.match(/\bM\s*(?:[1-9][0-9])\b/i)?.[0]?.replace(/\s/g, "");
    if (!value && key === "truckNo") value = raw.match(/\b[A-Z]{2}\s*\d{2}\s*[A-Z]{1,3}\s*\d{4}\b/i)?.[0];
    if (!value) continue;
    if (shape === numeric) out[key] = Number(value.replace(/[Oo]/g, "0").replace(/[lI]/g, "1").replace(",", "."));
    else if (key === "batchStartTime") {
      const [hours] = value.split(":");
      if (Number(hours) < 24) out[key] = value.padStart(5, "0");
    } else out[key] = value;
  }
  return out;
}
