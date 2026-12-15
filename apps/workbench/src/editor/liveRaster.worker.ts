// A cold graphics readback can block for several display intervals.
// The worker sees no document, user drawing or renderer identifier.
import { consistentRaster } from "./canvasRepaint";

self.postMessage(consistentRaster(() => new OffscreenCanvas(256, 256)));
