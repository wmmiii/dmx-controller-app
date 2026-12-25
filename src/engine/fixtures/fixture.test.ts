import { create } from '@bufbuild/protobuf';
import {
  OutputSchema,
  OutputTargetSchema,
  QualifiedFixtureIdSchema,
  TargetGroupSchema,
} from '@dmx-controller/proto/output_pb';

import { createNewProject } from '../../util/projectUtils';

import { deleteFixture } from './fixture';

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
