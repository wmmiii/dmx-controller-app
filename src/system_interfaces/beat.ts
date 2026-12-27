import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Beat sampling state listener
type BeatSamplingStateListener = (sampling: boolean) => void;
const beatSamplingListeners: Array<BeatSamplingStateListener> = [];

export function subscribeToBeatSamplingState(
  listener: BeatSamplingStateListener,
): () => void {
  beatSamplingListeners.push(listener);
  return () => {
    const index = beatSamplingListeners.indexOf(listener);
    if (index > -1) {
      beatSamplingListeners.splice(index, 1);
    }
  };
}

listen<{ sampling: boolean }>('beat-sampling-state', (event) => {
  beatSamplingListeners.forEach((l) => l(event.payload.sampling));
});

export async function addBeatSample(): Promise<void> {
  return invoke('add_beat_sample');
}

export async function setBpm(bpm: number): Promise<void> {
  return invoke('set_bpm', { bpm });
}
