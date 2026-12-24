import { MessageInitShape, create } from '@bufbuild/protobuf';
import { RenderModeSchema } from '@dmx-controller/proto/render_pb';
import { useEffect } from 'react';

import { setRenderMode } from '../system_interfaces/engine';

let modeLock = Promise.resolve();

function queueRenderMode(
  renderMode: MessageInitShape<typeof RenderModeSchema>,
) {
  modeLock = modeLock
    .then(() => setRenderMode(create(RenderModeSchema, renderMode)))
    // A rejection left in the chain would block every later mode change.
    .catch((err) => console.error('Failed to set render mode:', err));
}

export function useRenderMode(
  renderMode: MessageInitShape<typeof RenderModeSchema>,
  deps: unknown[],
) {
  // Apply the current render mode whenever it changes. No teardown here: a
  // dependency change should transition straight to the new mode, not flash
  // through blackout on the way.
  useEffect(() => {
    queueRenderMode(renderMode);
  }, deps);

  // Blackout only when the owner unmounts, so nothing keeps rendering after the
  // page/component that set the mode is gone.
  useEffect(() => {
    return () => {
      queueRenderMode({ mode: { case: 'blackout', value: {} } });
    };
  }, []);
}
