import { create } from '@bufbuild/protobuf';
import {
  OutputTarget,
  QualifiedFixtureId,
} from '@dmx-controller/proto/output_pb';
import { Project, ProjectSchema } from '@dmx-controller/proto/project_pb';

import { randomUint64 } from './numberUtils';

export function getActivePatch(project: Project) {
  return project?.patches[project.activePatch.toString()];
}

export function getOutput(project: Project, outputId: bigint) {
  const output = getActivePatch(project).outputs[outputId.toString()];
  if (!output) {
    throw Error(`Could not find output ${outputId}!`);
  }
  return output;
}

/**
 * Iterates through all occurrences of output targets and removes any that match the provided predicate.
 */
export function deleteFromOutputTargets(
  project: Project,
  deletePredicate: (id: QualifiedFixtureId) => boolean,
) {
  const deleteFromOutputTarget = (target: OutputTarget | undefined) => {
    if (target?.output.case === 'fixtures') {
      const fixtureIds = target.output.value.fixtureIds.filter(
        (id) => !deletePredicate(id),
      );
      target.output.value.fixtureIds = fixtureIds;
    }
  };

  // Delete from groups.
  for (const group of Object.values(project.groups)) {
    group.targets.forEach(deleteFromOutputTarget);
    group.targets = group.targets.filter(
      (t) =>
        t.output.case !== 'fixtures' || t.output.value.fixtureIds.length !== 0,
    );
  }

  // Delete from scenes.
  Object.values(project.scenes)
    .flatMap((s) => s.tileMap)
    .map((r) => r.tile!)
    .flatMap((p) => p.targetedEffects)
    .forEach((e) => deleteFromOutputTarget(e.outputTarget));

  // Delete from autopilot playlists.
  Object.values(project.playlists)
    .flatMap((p) => p.patterns)
    .flatMap((p) => p.targetedEffects)
    .forEach((e) => deleteFromOutputTarget(e.outputTarget));

  // Delete from timecoded shows.
  Object.values(project.shows)
    .flatMap((s) => s.outputs)
    .forEach((o) => deleteFromOutputTarget(o.outputTarget));
}

export function createNewProject() {
  const defaultColorPaletteId = randomUint64();
  const defaultPatchId = randomUint64();
  const defaultSceneId = randomUint64();

  return create(ProjectSchema, {
    name: 'Untitled Project',
    settings: {
      touchInterface: Boolean(window.ontouchstart),
    },
    activeScene: defaultSceneId,
    scenes: {
      [defaultSceneId.toString()]: {
        name: 'Default scene',
        tileMap: [],
        colorPalettes: [
          {
            id: defaultColorPaletteId,
            name: 'Default',
            primary: {
              color: {
                red: 1,
                green: 0,
                blue: 1,
              },
            },
            secondary: {
              color: {
                red: 0,
                green: 1,
                blue: 1,
              },
            },
            tertiary: {
              color: {
                red: 1,
                green: 1,
                blue: 0,
              },
            },
          },
        ],
        activeColorPalette: defaultColorPaletteId,
        lastActiveColorPalette: defaultColorPaletteId,
        colorPaletteTransitionDurationMs: 3000,
      },
    },
    liveBeat: {
      lengthMs: Math.floor(60_000 / 120),
      offsetMs: 0n,
    },
    activePatch: defaultPatchId,
    patches: {
      [defaultPatchId.toString()]: { name: 'Default Patch', outputs: {} },
    },
    fixtureDefinitions: {},
    controllerMapping: {},
  });
}
