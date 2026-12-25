import {
  create,
  equals,
  fromJsonString,
  toJsonString,
} from '@bufbuild/protobuf';
import {
  OutputTarget,
  OutputTargetSchema,
  QualifiedFixtureId,
  QualifiedFixtureIdSchema,
} from '@dmx-controller/proto/output_pb';
import { Project } from '@dmx-controller/proto/project_pb';

import { getActivePatch } from '../util/projectUtils';

import { sortedEntries } from '../util/sortUtils';
import { GROUP_ALL_ID } from './fixtures/writableDevice';

export function addToGroup(
  project: Project,
  groupId: bigint,
  target: OutputTarget,
) {
  const group = project.groups[groupId.toString()];

  // First add new target to the group.
  group.targets.push(target);

  // Next, collect all fixtures based on group;
  const fixtureMembers: QualifiedFixtureId[] = [];

  const frontier: bigint[] = group.targets
    .filter((t) => t.output.case === 'group')
    .map((t) => t.output.value as bigint);
  while (frontier.length != 0) {
    const groupId = frontier.pop()!;
    const group = project.groups[groupId.toString()];
    for (const output of group.targets.map((t) => t.output)) {
      switch (output.case) {
        case 'fixtures':
          for (const fixture of output.value.fixtureIds) {
            fixtureMembers.push(fixture);
          }
          break;
        case 'group':
          frontier.push(output.value);
          break;
        case 'display':
          // Displays are not fixtures, skip them.
          break;
        default:
          throw Error('Unknown output type in addAllFixtures!');
      }
    }
  }

  // Finally, remove any fixtures that are also included in groups.
  group.targets = group.targets.filter((t) => {
    switch (t.output.case) {
      case 'fixtures':
        for (const id of t.output.value.fixtureIds) {
          if (
            fixtureMembers.find((member) =>
              equals(QualifiedFixtureIdSchema, member, id),
            )
          ) {
            return false;
          }
        }
        return true;
      case 'group':
      case 'display':
        return true;
      default:
        throw Error('Unknown output type in addToGroup!');
    }
  });
}

/**
 * Returns fixtures and groups that may be added to the provided group.
 */
export function getApplicableMembers(
  project: Project,
  groupId: bigint,
): OutputTarget[] {
  const groupMembers: bigint[] = [groupId];
  const fixtureMembers: QualifiedFixtureId[] = [];
  const displayMembers: bigint[] = [];

  // First collect all existing members of the group.
  const frontier: bigint[] = [groupId];
  while (frontier.length != 0) {
    const groupId = frontier.pop()!;
    const group = project.groups[groupId.toString()];
    for (const output of group.targets.map((t) => t.output)) {
      switch (output.case) {
        case 'fixtures':
          for (const fixture of output.value.fixtureIds) {
            if (fixture.patch === project.activePatch) {
              fixtureMembers.push(fixture);
            }
          }
          break;
        case 'group':
          groupMembers.push(output.value);
          frontier.push(output.value);
          break;
        case 'display':
          displayMembers.push(output.value);
          break;
        case undefined:
          break;
      }
    }
  }

  // Next collect all output targets not in the group.
  const applicable: OutputTarget[] = [];
  for (const testGroupId of Object.keys(project.groups).map(BigInt)) {
    if (
      groupMembers.indexOf(testGroupId) == -1 &&
      !isTransitiveMemberOfGroup(project, groupId, testGroupId)
    ) {
      applicable.push(
        create(OutputTargetSchema, {
          output: {
            case: 'group',
            value: testGroupId,
          },
        }),
      );
    }
  }
  for (const [outputId, output] of sortedEntries(
    getActivePatch(project).outputs,
  )) {
    switch (output.output.case) {
      case 'sacnDmxOutput':
      case 'artnetDmxOutput':
      case 'serialDmxOutput':
        {
          const dmxOutput = output.output.value;
          for (const fixtureId of Object.keys(dmxOutput.fixtures)) {
            if (
              fixtureMembers.find(
                (m) =>
                  m.output.toString() === outputId &&
                  m.fixture.toString() === fixtureId,
              ) == null
            ) {
              applicable.push(
                create(OutputTargetSchema, {
                  output: {
                    case: 'fixtures',
                    value: {
                      fixtureIds: [
                        {
                          patch: project.activePatch,
                          output: BigInt(outputId),
                          fixture: BigInt(fixtureId),
                        },
                      ],
                    },
                  },
                }),
              );
            }
          }
        }
        break;
      case 'wledOutput':
        const wledOutput = output.output.value;
        for (const segmentId of Object.keys(wledOutput.segments)) {
          applicable.push(
            create(OutputTargetSchema, {
              output: {
                case: 'fixtures',
                value: {
                  fixtureIds: [
                    {
                      patch: project.activePatch,
                      output: BigInt(outputId),
                      fixture: BigInt(segmentId),
                    },
                  ],
                },
              },
            }),
          );
        }
        break;
      // DDP outputs are not added to groups - users add virtual displays instead
      case 'ddpOutput':
      case undefined:
        break;
    }
  }

  // Add virtual displays that are not already in the group
  for (const displayId of Object.keys(project.displays).map(BigInt)) {
    if (!displayMembers.includes(displayId)) {
      applicable.push(
        create(OutputTargetSchema, {
          output: {
            case: 'display',
            value: displayId,
          },
        }),
      );
    }
  }

  return applicable;
}

function isTransitiveMemberOfGroup(
  project: Project,
  potentialMember: bigint,
  test: bigint,
) {
  const frontier: bigint[] = [test];
  while (frontier.length != 0) {
    const groupId = frontier.pop()!;
    const group = project.groups[groupId.toString()];
    if (
      group.targets.find(
        (t) => t.output.case === 'group' && t.output.value === potentialMember,
      )
    ) {
      return true;
    } else {
      frontier.push(
        ...group.targets
          .filter((t) => t.output.case === 'group')
          .map((t) => t.output.value as bigint),
      );
    }
  }
  return false;
}

export function getAllFixtures(
  project: Project,
  groupId: bigint,
): QualifiedFixtureId[] {
  const fixtureIds: Set<string> = new Set();

  if (groupId === GROUP_ALL_ID) {
    for (const [outputId, output] of sortedEntries(
      getActivePatch(project).outputs,
    )) {
      switch (output.output.case) {
        case 'ddpOutput':
          fixtureIds.add(
            toJsonString(
              QualifiedFixtureIdSchema,
              create(QualifiedFixtureIdSchema, {
                patch: project.activePatch,
                output: BigInt(outputId),
                fixture: 0n,
              }),
            ),
          );
          break;
        case 'sacnDmxOutput':
        case 'artnetDmxOutput':
        case 'serialDmxOutput':
          for (const fixtureId of Object.keys(output.output.value.fixtures)) {
            fixtureIds.add(
              toJsonString(
                QualifiedFixtureIdSchema,
                create(QualifiedFixtureIdSchema, {
                  patch: project.activePatch,
                  output: BigInt(outputId),
                  fixture: BigInt(fixtureId),
                }),
              ),
            );
          }
          break;
        case 'wledOutput':
          for (const segmentId of Object.keys(output.output.value.segments)) {
            fixtureIds.add(
              toJsonString(
                QualifiedFixtureIdSchema,
                create(QualifiedFixtureIdSchema, {
                  patch: project.activePatch,
                  output: BigInt(outputId),
                  fixture: BigInt(segmentId),
                }),
              ),
            );
          }
          break;
        default:
          throw Error(
            `Unknown output type in getAllFixtures! ${output.output.case}`,
          );
      }
    }
  } else {
    const frontier: bigint[] = [groupId];
    while (frontier.length > 0) {
      const groupId = frontier.pop();
      const group = project.groups[groupId!.toString()];
      for (const t of group.targets) {
        switch (t.output.case) {
          case 'fixtures':
            for (const fixtureId of t.output.value.fixtureIds) {
              if (fixtureId.patch === project.activePatch) {
                fixtureIds.add(
                  toJsonString(QualifiedFixtureIdSchema, fixtureId),
                );
              }
            }
            break;
          case 'group':
            frontier.push(t.output.value);
            break;
          case 'display':
            // Displays are not fixtures, skip them.
            break;
          default:
            throw Error('Unknown output type in getAllFixtures!');
        }
      }
    }
  }

  return [...fixtureIds].map((json) =>
    fromJsonString(QualifiedFixtureIdSchema, json),
  );
}

export function deleteTargetGroup(project: Project, groupId: bigint) {
  const deleteFromOutputTarget = (hasTarget: {
    outputTarget?: OutputTarget;
  }) => {
    if (
      hasTarget.outputTarget?.output.case === 'group' &&
      hasTarget.outputTarget.output.value === groupId
    ) {
      delete hasTarget.outputTarget;
    }
  };

  // Remove group from scenes.
  for (const scene of Object.values(project.scenes)) {
    for (const tile of scene.tileMap) {
      for (const targetedEffect of tile.tile!.targetedEffects) {
        deleteFromOutputTarget(targetedEffect);
        if (
          targetedEffect.outputTarget?.output.case === 'group' &&
          targetedEffect.outputTarget.output.value === groupId
        ) {
          delete targetedEffect.outputTarget;
        }
      }
    }
  }

  // Remove group from autopilot playlist.
  for (const playlist of Object.values(project.playlists)) {
    for (const pattern of playlist.patterns) {
      for (const targetedEffect of pattern.targetedEffects) {
        deleteFromOutputTarget(targetedEffect);
        if (
          targetedEffect.outputTarget?.output.case === 'group' &&
          targetedEffect.outputTarget.output.value === groupId
        ) {
          delete targetedEffect.outputTarget;
        }
      }
    }
  }

  // Remove group from timecoded shows.
  for (const show of Object.values(project.shows)) {
    for (const output of show.outputs) {
      deleteFromOutputTarget(output);
    }
  }

  // Remove group from other groups.
  for (const group of Object.values(project.groups)) {
    group.targets = group.targets.filter(
      (t) => t.output.case !== 'group' || t.output.value !== groupId,
    );
  }

  // Finally, delete the group.
  delete project.groups[groupId.toString()];
}
