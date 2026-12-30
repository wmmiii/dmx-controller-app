import { create } from '@bufbuild/protobuf';
import { DmxFixtureDefinitionSchema } from '@dmx-controller/proto/dmx_pb';
import { FixtureDefinitionsSchema } from '@dmx-controller/proto/fixture_definitions_pb';
import {
  OutputSchema,
  OutputTargetSchema,
  QualifiedFixtureIdSchema,
  TargetGroupSchema,
} from '@dmx-controller/proto/output_pb';

import { createNewProject } from '../../util/projectUtils';

import { deleteFixture, getAvailablePatterns } from './fixture';

const OUTPUT_ID = 10n;
const OTHER_OUTPUT_ID = 11n;

function setup() {
  const project = createNewProject();
  const fixtureId = (output: bigint, fixture: bigint) =>
    create(QualifiedFixtureIdSchema, {
      patch: project.activePatch,
      output,
      fixture,
    });
  const outputs = project.patches[project.activePatch.toString()].outputs;
  for (const id of [OUTPUT_ID, OTHER_OUTPUT_ID]) {
    outputs[id.toString()] = create(OutputSchema, {
      output: {
        case: 'serialDmxOutput',
        value: { fixtures: { '1': { name: 'one' }, '2': { name: 'two' } } },
      },
    });
  }
  return { project, fixtureId };
}

describe('deleteFixture', () => {
  it('Should only remove the deleted fixture from groups', () => {
    const { project, fixtureId } = setup();
    project.groups['1'] = create(TargetGroupSchema, {
      targets: [
        create(OutputTargetSchema, {
          output: {
            case: 'fixtures',
            value: {
              fixtureIds: [
                fixtureId(OUTPUT_ID, 1n),
                fixtureId(OUTPUT_ID, 2n),
                fixtureId(OTHER_OUTPUT_ID, 1n),
              ],
            },
          },
        }),
      ],
    });

    deleteFixture(project, fixtureId(OUTPUT_ID, 1n));

    const target = project.groups['1'].targets[0].output;
    expect(target.case === 'fixtures' && target.value.fixtureIds).toEqual([
      fixtureId(OUTPUT_ID, 2n),
      fixtureId(OTHER_OUTPUT_ID, 1n),
    ]);
  });

  it('Should keep nested groups and displays, and drop emptied targets', () => {
    const { project, fixtureId } = setup();
    project.groups['1'] = create(TargetGroupSchema, {
      targets: [
        create(OutputTargetSchema, { output: { case: 'group', value: 2n } }),
        create(OutputTargetSchema, { output: { case: 'display', value: 3n } }),
        create(OutputTargetSchema, {
          output: {
            case: 'fixtures',
            value: { fixtureIds: [fixtureId(OUTPUT_ID, 1n)] },
          },
        }),
      ],
    });

    deleteFixture(project, fixtureId(OUTPUT_ID, 1n));

    expect(project.groups['1'].targets.map((t) => t.output.case)).toEqual([
      'group',
      'display',
    ]);
  });
});

describe('getAvailablePatterns', () => {
  function setupPatterns() {
    const { project, fixtureId } = setup();
    const definition = (name: string, patternId: string) =>
      create(DmxFixtureDefinitionSchema, {
        name,
        modes: { mode: {}, 'other-mode': {} },
        patterns: {
          [patternId]: { name: 'Gobo', modeChannels: { mode: {} } },
        },
      });
    project.fixtureDefinitions = create(FixtureDefinitionsSchema, {
      dmxFixtureDefinitions: {
        '1': definition('Spot', '100'),
        '2': definition('Wash', '200'),
      },
    });
    const output =
      project.patches[project.activePatch.toString()].outputs[
        OUTPUT_ID.toString()
      ].output;
    if (output.case !== 'serialDmxOutput') {
      throw Error('Expected a serial output!');
    }
    for (const id of ['1', '2']) {
      output.value.fixtures[id].fixtureDefinitionId = BigInt(id);
      output.value.fixtures[id].fixtureMode = 'mode';
    }
    return { project, fixtureId };
  }

  it('Should only return patterns of the targeted fixtures', () => {
    const { project, fixtureId } = setupPatterns();
    const target = create(OutputTargetSchema, {
      output: {
        case: 'fixtures',
        value: { fixtureIds: [fixtureId(OUTPUT_ID, 1n)] },
      },
    });

    expect(getAvailablePatterns(target, project)).toEqual({
      '100': 'Spot: Gobo',
    });
  });

  it('Should return patterns of every fixture when there is no target', () => {
    const { project } = setupPatterns();

    expect(getAvailablePatterns(undefined, project)).toEqual({
      '100': 'Spot: Gobo',
      '200': 'Wash: Gobo',
    });
  });

  it('Should not return patterns missing the mode of the fixture', () => {
    const { project } = setupPatterns();
    const { output } =
      project.patches[project.activePatch.toString()].outputs[
        OUTPUT_ID.toString()
      ];
    if (output.case !== 'serialDmxOutput') {
      throw Error('Expected a serial output!');
    }
    output.value.fixtures['1'].fixtureMode = 'other-mode';

    expect(getAvailablePatterns(undefined, project)).toEqual({
      '200': 'Wash: Gobo',
    });
  });

  it('Should not return patterns for displays', () => {
    const { project } = setupPatterns();
    const target = create(OutputTargetSchema, {
      output: { case: 'display', value: 3n },
    });

    expect(getAvailablePatterns(target, project)).toEqual({});
  });
});
