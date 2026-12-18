/// <reference lib="webworker" />
import { analyze, type AnalyzeInput } from "./analyze.ts";

self.onmessage = (e: MessageEvent<{ id: number; input: AnalyzeInput }>) => {
  const { id, input } = e.data;
  try {
    (self as unknown as Worker).postMessage({ id, ok: true, view: analyze(input) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: (err as Error).message });
  }
};
