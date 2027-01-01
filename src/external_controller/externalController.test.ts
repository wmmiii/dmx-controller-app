import { ControllerBindings_MidiChannel_InputType as InputType } from '@dmx-controller/proto/controller_pb';
import { type Project } from '@dmx-controller/proto/project_pb';

import { createNewProject } from '../util/projectUtils';
import { getActiveScene } from '../util/sceneUtils';

import {
  GLOBAL_INPUTS,
  type InputId,
  bindChannel,
  colorPaletteId,
  deleteBinding,
  deleteBindings,
  findOverlappingBindings,
  getDeviceBindings,
  getOrCreateDeviceBindingId,
  inputContextName,
  inputIdKey,
  inputName,
  inputSceneId,
  tileStrengthId,
} from './externalController';

const CHANNEL = '176, 1';
const CHANNEL_2 = '176, 2';
const SCENE_A = 1n;
const SCENE_B = 2n;
const TILE = 100n;
const BEAT_MATCH = GLOBAL_INPUTS.find((id) => id.case === 'beatMatchId')!;

describe('externalController', () => {
  let project: Project;
  let device: bigint;

  const bind = (channel: string, id: InputId, deviceBindingId = device) =>
    bindChannel(project, deviceBindingId, channel, InputType.BINARY, id);
  const bound = (deviceBindingId = device) =>
    getDeviceBindings(project, deviceBindingId).map(
      (b) => `${b.channel} -> ${inputIdKey(b.id)}`,
    );

  beforeEach(() => {
    project = createNewProject();
    device = getOrCreateDeviceBindingId(project, 'Device').deviceBindingId;
  });

  describe('getOrCreateDeviceBindingId', () => {
    it('reuses the ID of a known device', () => {
      expect(getOrCreateDeviceBindingId(project, 'Device')).toEqual({
        deviceBindingId: device,
        created: false,
      });
    });

    it('works on projects without any controller bindings', () => {
      project.controllerBindings = undefined;

      const { deviceBindingId, created } = getOrCreateDeviceBindingId(
        project,
        'Device',
      );

      expect(created).toBe(true);
      expect(getDeviceBindings(project, deviceBindingId)).toEqual([]);
    });
  });

  describe('bindChannel', () => {
    it('stores the channel, its type, and a matching action', () => {
      const id = tileStrengthId(SCENE_A, TILE);
      bindChannel(project, device, CHANNEL, InputType.CONTINUOUS, id);

      const [binding] = getDeviceBindings(project, device);
      expect(binding).toMatchObject({
        channel: CHANNEL,
        type: InputType.CONTINUOUS,
        action: {
          case: 'tileStrengthAction',
          value: { invert: false, hold: false },
        },
      });
      expect(inputIdKey(binding.id)).toBe(inputIdKey(id));
    });

    it('allows several channels to trigger the same input', () => {
      bind(CHANNEL, BEAT_MATCH);
      bind(CHANNEL_2, BEAT_MATCH);

      expect(bound()).toEqual([
        `${CHANNEL} -> beatMatchId`,
        `${CHANNEL_2} -> beatMatchId`,
      ]);
    });

    it('replaces what the channel triggered in the same scene', () => {
      const palette = colorPaletteId(SCENE_A, 5n);
      bind(CHANNEL, tileStrengthId(SCENE_A, TILE));
      bind(CHANNEL, palette);

      expect(bound()).toEqual([`${CHANNEL} -> ${inputIdKey(palette)}`]);
    });

    it('keeps what the channel triggers in other scenes', () => {
      bind(CHANNEL, tileStrengthId(SCENE_A, TILE));
      bind(CHANNEL, tileStrengthId(SCENE_B, TILE));

      expect(bound()).toHaveLength(2);
    });

    it('replaces scene bindings when binding a global input', () => {
      bind(CHANNEL, tileStrengthId(SCENE_A, TILE));
      bind(CHANNEL, tileStrengthId(SCENE_B, TILE));
      bind(CHANNEL, BEAT_MATCH);

      expect(bound()).toEqual([`${CHANNEL} -> beatMatchId`]);
    });
  });

  it('finds only bindings that can be active at the same time', () => {
    bind(CHANNEL, tileStrengthId(SCENE_A, TILE));
    bind(CHANNEL_2, BEAT_MATCH);

    const overlapping = (channel: string, id: InputId) =>
      findOverlappingBindings(project, device, channel, id).length;

    expect(overlapping(CHANNEL, colorPaletteId(SCENE_A, 5n))).toBe(1);
    expect(overlapping(CHANNEL, colorPaletteId(SCENE_B, 5n))).toBe(0);
    expect(overlapping(CHANNEL, BEAT_MATCH)).toBe(1);
    expect(overlapping(CHANNEL_2, colorPaletteId(SCENE_B, 5n))).toBe(1);
  });

  it('deletes a single binding', () => {
    bind(CHANNEL, BEAT_MATCH);
    bind(CHANNEL_2, BEAT_MATCH);

    const [first] = getDeviceBindings(project, device);
    deleteBinding(project, device, first.inputBindingId);

    expect(bound()).toEqual([`${CHANNEL_2} -> beatMatchId`]);
  });

  it('deletes matching bindings from every device', () => {
    const other = getOrCreateDeviceBindingId(project, 'Other').deviceBindingId;
    bind(CHANNEL, tileStrengthId(SCENE_A, TILE));
    bind(CHANNEL_2, BEAT_MATCH);
    bind(CHANNEL, tileStrengthId(SCENE_A, TILE), other);
    bind(CHANNEL_2, tileStrengthId(SCENE_B, TILE), other);

    deleteBindings(project, (id) => inputSceneId(id) === SCENE_A);

    expect(bound()).toEqual([`${CHANNEL_2} -> beatMatchId`]);
    expect(bound(other)).toEqual([
      `${CHANNEL_2} -> ${inputIdKey(tileStrengthId(SCENE_B, TILE))}`,
    ]);
  });

  it('names inputs after what they control', () => {
    const scene = getActiveScene(project);
    const id = colorPaletteId(project.activeScene, scene.colorPalettes[0].id);

    expect(inputName(project, BEAT_MATCH)).toBe('Tap to learn beat');
    expect(inputContextName(project, BEAT_MATCH)).toBe('Global');
    expect(inputName(project, id)).toBe('Switch to palette "Default"');
    expect(inputContextName(project, id)).toBe('Scene "Default scene"');
  });
});
