/// <reference lib="webworker" />
import { runLab, type LabConfig, type LabSummary } from "./sim.ts";

export type LabRequest = { id: number; configs: LabConfig[] };
export type LabResponse =
  { id: number; ok: true; results: LabSummary[] } | { id: number; ok: false; error: string };

self.onmessage = (e: MessageEvent<LabRequest>) => {
  const { id, configs } = e.data;
  try {
    const results = configs.map(runLab);
    (self as unknown as Worker).postMessage({ id, ok: true, results } satisfies LabResponse);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error: (err as Error).message,
    } satisfies LabResponse);
  }
};
