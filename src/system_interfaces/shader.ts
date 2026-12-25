import { fromBinary } from '@bufbuild/protobuf';
import {
  VisualizerCompilationResult,
  VisualizerCompilationResultSchema,
} from '@dmx-controller/proto/ipc_pb';
import {
  Visualizer,
  VisualizerSchema,
} from '@dmx-controller/proto/visualizer_pb';
import { invoke } from '@tauri-apps/api/core';

export async function compileVisualizer(
  id: bigint,
  glslSource: string,
): Promise<VisualizerCompilationResult> {
  const bytes = await invoke<number[]>('compile_visualizer', {
    id: id.toString(),
    glslSource,
  });
  return fromBinary(VisualizerCompilationResultSchema, new Uint8Array(bytes));
}

export async function getBuiltinVisualizers(): Promise<{
  [id: string]: Visualizer;
}> {
  const result = await invoke<Record<string, number[]>>(
    'get_builtin_visualizers',
  );
  return Object.fromEntries(
    Object.entries(result).map(([id, bytes]) => [
      id,
      fromBinary(VisualizerSchema, new Uint8Array(bytes)),
    ]),
  );
}
