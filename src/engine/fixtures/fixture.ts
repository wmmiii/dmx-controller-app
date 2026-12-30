import {
  OutputTarget,
  QualifiedFixtureId,
} from '@dmx-controller/proto/output_pb';
import { Project } from '@dmx-controller/proto/project_pb';

import { deleteFromOutputTargets, getOutput } from '../../util/projectUtils';
import {
  ALL_CHANNELS,
  AmountChannel,
  COLOR_CHANNELS,
  ChannelTypes,
  ColorChannel,
  WLED_CHANNELS,
} from '../channel';
import { getAllFixtures } from '../group';

import { getDmxFixtureChannels, getDmxFixturePatterns } from './dmxDevices';
import { GROUP_ALL_ID } from './writableDevice';

export function getAvailableChannels(
  target: OutputTarget | undefined,
  project: Project,
): ChannelTypes[] {
  if (!target || !target.output.case) {
    return ALL_CHANNELS;
  }

  let fixtureIds: QualifiedFixtureId[];
  switch (target.output.case) {
    case 'fixtures':
      fixtureIds = target.output.value.fixtureIds.filter(
        (id) => id.patch === project.activePatch,
      );
      break;
    case 'group':
      fixtureIds = getAllFixtures(project, target.output.value);
      break;
    case 'display':
      // Displays support RGB color and dimmer channels
      return [...COLOR_CHANNELS, 'dimmer'];
    default:
      throw Error(
        `Unknown target type in getAvailableChannels! ${target['output']['case']}`,
      );
  }

  const channels: Set<ChannelTypes> = new Set();

  for (const fixtureId of fixtureIds) {
    const output = getOutput(project, fixtureId.output);
    switch (output.output.case) {
      case 'sacnDmxOutput':
      case 'artnetDmxOutput':
      case 'serialDmxOutput':
        getDmxFixtureChannels(
          project,
          output.output.value,
          fixtureId.fixture,
        ).forEach((c) => channels.add(c));
        break;
      case 'wledOutput':
        WLED_CHANNELS.forEach((c) => channels.add(c));
        const colorChannels: ColorChannel[] = ['red', 'green', 'blue'];
        colorChannels.forEach((c) => channels.add(c));
        const amountChannels: AmountChannel[] = ['dimmer', 'speed'];
        amountChannels.forEach((c) => channels.add(c));
        break;
      case 'ddpOutput':
        // DDP devices don't themselves have channels.
        break;
      default:
        throw Error('Tried to get channels of unknown output type!');
    }
  }
  return Array.from(channels).sort(
    (a, b) => ALL_CHANNELS.indexOf(a) - ALL_CHANNELS.indexOf(b),
  );
}

export function getAvailablePatterns(
  target: OutputTarget | undefined,
  project: Project,
): { [patternId: string]: string } {
  let fixtureIds: QualifiedFixtureId[];
  switch (target?.output.case) {
    case 'fixtures':
      fixtureIds = target.output.value.fixtureIds.filter(
        (id) => id.patch === project.activePatch,
      );
      break;
    case 'group':
      fixtureIds = getAllFixtures(project, target.output.value);
      break;
    case 'display':
      return {};
    case undefined:
      fixtureIds = getAllFixtures(project, GROUP_ALL_ID);
      break;
  }

  const patterns: { [patternId: string]: string } = {};
  for (const fixtureId of fixtureIds) {
    const { output } = getOutput(project, fixtureId.output);
    switch (output.case) {
      case 'sacnDmxOutput':
      case 'artnetDmxOutput':
      case 'serialDmxOutput':
        Object.assign(
          patterns,
          getDmxFixturePatterns(project, output.value, fixtureId.fixture),
        );
        break;
      case 'wledOutput':
      case 'ddpOutput':
        // Only DMX fixtures have patterns.
        break;
      default:
        throw Error('Tried to get patterns of unknown output type!');
    }
  }
  return patterns;
}

export function deleteFixture(project: Project, fixtureId: QualifiedFixtureId) {
  deleteFromOutputTargets(
    project,
    (id) =>
      id.patch === fixtureId.patch &&
      id.output === fixtureId.output &&
      id.fixture === fixtureId.fixture,
  );

  const output = getOutput(project, fixtureId.output).output;
  switch (output.case) {
    case 'sacnDmxOutput':
    case 'artnetDmxOutput':
    case 'serialDmxOutput':
      delete output.value.fixtures[fixtureId.fixture.toString()];
      break;
    default:
      throw Error(`Unknown output type in deleteFixture! ${output.case}`);
  }
}
