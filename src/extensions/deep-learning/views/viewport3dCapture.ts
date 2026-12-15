export type Viewport3DCaptureHandler = () => Promise<string | null> | string | null;

let registeredCaptureHandler: Viewport3DCaptureHandler | null = null;

/** Registers the active 3D viewport PNG capture callback from TensorViewport3D. */
export function registerViewport3DCapture(handler: Viewport3DCaptureHandler): () => void {
  registeredCaptureHandler = handler;
  return () => {
    if (registeredCaptureHandler === handler) {
      registeredCaptureHandler = null;
    }
  };
}

/** Captures a PNG data URL from the mounted 3D viewport, or returns null when unavailable. */
export async function invokeViewport3DCapture(): Promise<string | null> {
  if (!registeredCaptureHandler) return null;
  return registeredCaptureHandler();
}
