import { create } from '@bufbuild/protobuf';
import {
  ControllerBindingsSchema,
  ControllerBindings_BeatMatchIdSchema,
  ControllerBindings_ColorPaletteIdSchema,
  ControllerBindings_DeviceBindingSchema,
  ControllerBindings_FirstBeatIdSchema,
  type ControllerBindings_InputBinding,
  ControllerBindings_InputBindingSchema,
  ControllerBindings_SetTempoIdSchema,
  ControllerBindings_TileStrengthIdSchema,
  ControllerBindings_MidiChannel_InputType as InputType,
} from '@dmx-controller/proto/controller_pb';
import { type Project } from '@dmx-controller/proto/project_pb';

import { randomUint64 } from '../util/numberUtils';

type InputBinding = ControllerBindings_InputBinding;

/** Identifies the thing in the project that an input controls. */
export type InputId = Extract<InputBinding['id'], { case: string }>;

export type ControllerChannel = string;

export interface IdentifiedBinding {
  inputBindingId: string;
  id: InputId;
  channel: ControllerChannel;
  type: InputType;
  action: InputBinding['action'];
}

/** Inputs that can be bound and triggered regardless of the active scene. */
export const GLOBAL_INPUTS: readonly InputId[] = [
  { case: 'setTempoId', value: create(ControllerBindings_SetTempoIdSchema) },
  { case: 'firstBeatId', value: create(ControllerBindings_FirstBeatIdSchema) },
  { case: 'beatMatchId', value: create(ControllerBindings_BeatMatchIdSchema) },
];

export function tileStrengthId(sceneId: bigint, tileId: bigint): InputId {
  return {
    case: 'tileStrengthId',
    value: create(ControllerBindings_TileStrengthIdSchema, { sceneId, tileId }),
  };
}

export function colorPaletteId(sceneId: bigint, paletteId: bigint): InputId {
  return {
    case: 'colorPaletteId',
    value: create(ControllerBindings_ColorPaletteIdSchema, {
      sceneId,
      paletteId,
    }),
  };
}

/** Two IDs refer to the same input exactly when their keys are equal. */
export function inputIdKey(id: InputId): string {
  switch (id.case) {
    case 'beatMatchId':
    case 'firstBeatId':
    case 'setTempoId':
      return id.case;
    case 'tileStrengthId':
      return `${id.case}:${id.value.sceneId}:${id.value.tileId}`;
    case 'colorPaletteId':
      return `${id.case}:${id.value.sceneId}:${id.value.paletteId}`;
  }
}

/** The scene that must be active for the input to apply, or `null` if it always does. */
export function inputSceneId(id: InputId): bigint | null {
  switch (id.case) {
    case 'beatMatchId':
    case 'firstBeatId':
    case 'setTempoId':
      return null;
    case 'tileStrengthId':
    case 'colorPaletteId':
      return id.value.sceneId;
  }
}

export function inputName(project: Project, id: InputId): string {
  switch (id.case) {
    case 'beatMatchId':
      return 'Tap to learn beat';
    case 'firstBeatId':
      return 'Set first beat';
    case 'setTempoId':
      return 'Set BPM';
    case 'tileStrengthId': {
      const { sceneId, tileId } = id.value;
      const tile = project.scenes[sceneId.toString()]?.tileMap.find(
        (t) => t.id === tileId,
      )?.tile;
      return `Strength of tile "${tile?.name ?? 'Unknown'}"`;
    }
    case 'colorPaletteId': {
      const { sceneId, paletteId } = id.value;
      const palette = project.scenes[sceneId.toString()]?.colorPalettes.find(
        (p) => p.id === paletteId,
      );
      return `Switch to palette "${palette?.name ?? 'Unknown'}"`;
    }
  }
}

export function inputContextName(project: Project, id: InputId): string {
  const sceneId = inputSceneId(id);
  if (sceneId === null) {
    return 'Global';
  }
  return `Scene "${project.scenes[sceneId.toString()]?.name ?? 'Unknown'}"`;
}

/** The only type of control the input accepts, or `null` if it accepts any. */
export function requiredInputType(id: InputId): InputType | null {
  switch (id.case) {
    case 'beatMatchId':
    case 'firstBeatId':
      return InputType.BINARY;
    case 'setTempoId':
      return InputType.CONTINUOUS;
    case 'tileStrengthId':
    case 'colorPaletteId':
      return null;
  }
}

function defaultAction(id: InputId) {
  switch (id.case) {
    case 'beatMatchId':
      return { case: 'beatMatchAction' as const, value: {} };
    case 'firstBeatId':
      return { case: 'firstBeatAction' as const, value: {} };
    case 'setTempoId':
      return { case: 'setTempoAction' as const, value: {} };
    case 'tileStrengthId':
      return { case: 'tileStrengthAction' as const, value: {} };
    case 'colorPaletteId':
      return { case: 'colorPaletteAction' as const, value: {} };
  }
}

/** Returns the binding ID for a device, registering the device if it's new. */
export function getOrCreateDeviceBindingId(
  project: Project,
  deviceName: string,
): { deviceBindingId: bigint; created: boolean } {
  project.controllerBindings ??= create(ControllerBindingsSchema);
  const { deviceNameToBinding, deviceBindings } = project.controllerBindings;

  const existing = deviceNameToBinding[deviceName];
  if (existing !== undefined) {
    return { deviceBindingId: existing, created: false };
  }

  const deviceBindingId = randomUint64();
  deviceNameToBinding[deviceName] = deviceBindingId;
  deviceBindings[deviceBindingId.toString()] = create(
    ControllerBindings_DeviceBindingSchema,
  );
  return { deviceBindingId, created: true };
}

/** Returns every binding for a device, including those for inactive scenes. */
export function getDeviceBindings(
  project: Project,
  deviceBindingId: bigint,
): IdentifiedBinding[] {
  const inputBindings =
    project.controllerBindings?.deviceBindings[deviceBindingId.toString()]
      ?.inputBindings ?? {};

  return Object.entries(inputBindings)
    .flatMap(([inputBindingId, { binding, id, action }]) =>
      binding.case === 'midiChannel' && id.case !== undefined
        ? [
            {
              inputBindingId,
              id,
              channel: binding.value.channelId,
              type: binding.value.type,
              action,
            },
          ]
        : [],
    )
    .sort((a, b) => a.channel.localeCompare(b.channel));
}

/** Returns the bindings on a channel that can be active at the same time as `id`. */
export function findOverlappingBindings(
  project: Project,
  deviceBindingId: bigint,
  channel: ControllerChannel,
  id: InputId,
): IdentifiedBinding[] {
  const sceneId = inputSceneId(id);
  return getDeviceBindings(project, deviceBindingId).filter((b) => {
    const otherSceneId = inputSceneId(b.id);
    return (
      b.channel === channel &&
      (sceneId === null || otherSceneId === null || sceneId === otherSceneId)
    );
  });
}

/**
 * Binds a channel to an input, replacing whatever the channel already triggers
 * in the same context. Other channels bound to the same input are kept.
 */
export function bindChannel(
  project: Project,
  deviceBindingId: bigint,
  channel: ControllerChannel,
  type: InputType,
  id: InputId,
): void {
  const device =
    project.controllerBindings?.deviceBindings[deviceBindingId.toString()];
  if (!device) {
    throw new Error(`No controller bindings for device ${deviceBindingId}!`);
  }

  for (const { inputBindingId } of findOverlappingBindings(
    project,
    deviceBindingId,
    channel,
    id,
  )) {
    delete device.inputBindings[inputBindingId];
  }

  device.inputBindings[randomUint64().toString()] = create(
    ControllerBindings_InputBindingSchema,
    {
      binding: { case: 'midiChannel', value: { channelId: channel, type } },
      id,
      action: defaultAction(id),
    },
  );
}

export function deleteBinding(
  project: Project,
  deviceBindingId: bigint,
  inputBindingId: string,
): void {
  const device =
    project.controllerBindings?.deviceBindings[deviceBindingId.toString()];
  delete device?.inputBindings[inputBindingId];
}

/** Deletes matching bindings from every device, including disconnected ones. */
export function deleteBindings(
  project: Project,
  predicate: (id: InputId) => boolean,
): void {
  for (const device of Object.values(
    project.controllerBindings?.deviceBindings ?? {},
  )) {
    for (const [inputBindingId, { id }] of Object.entries(
      device.inputBindings,
    )) {
      if (id.case !== undefined && predicate(id)) {
        delete device.inputBindings[inputBindingId];
      }
    }
  }
}
