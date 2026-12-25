import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { RenderUpdateSchema } from '@dmx-controller/proto/ipc_pb';
import { RenderMode, RenderModeSchema } from '@dmx-controller/proto/render_pb';
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import {
  RenderError,
  triggerDisplaySubscriptions,
  triggerDmxSubscriptions,
  triggerErrorSubscriptions,
  triggerWledSubscriptions,
} from '../engine/renderRouter';

// Event payload types from Tauri backend
interface RenderErrorEvent {
  output_id: string;
  message: string;
}

export async function setRenderMode(renderMode: RenderMode) {
  const renderModeBytes = toBinary(RenderModeSchema, renderMode);
  await invoke<number[]>('set_render_mode', {
    renderModeBinary: Array.from(renderModeBytes),
  });
}

// Initialize Tauri render event listeners at module load
initRenderListeners();

/**
 * Initialize Tauri render event listeners.
 * Listeners exist for the lifetime of the application.
 */
async function initRenderListeners(): Promise<void> {
  const channel = new Channel<ArrayBuffer>((message) => {
    const { id, data } = fromBinary(
      RenderUpdateSchema,
      new Uint8Array(message),
    );
    switch (data.case) {
      case 'dmx':
        triggerDmxSubscriptions(id, data.value);
        break;
      case 'wled':
        triggerWledSubscriptions(id, data.value);
        break;
      case 'display':
        triggerDisplaySubscriptions(id, data.value);
        break;
    }
  });
  await invoke('subscribe_to_render', { channel });

  // Listen for render error events from Tauri backend
  await listen<RenderErrorEvent>('render-error', (event) => {
    const payload = event.payload;
    const outputId = BigInt(payload.output_id);
    const error: RenderError = {
      outputId,
      message: payload.message,
    };

    // Trigger error subscriptions in renderRouter
    triggerErrorSubscriptions(outputId, error);
  });

  // Listen for render error clear events from Tauri backend
  await listen<string>('render-error-clear', (event) => {
    const outputId = BigInt(event.payload);
    // Trigger error subscriptions with null to clear the error
    triggerErrorSubscriptions(outputId, null);
  });
}
