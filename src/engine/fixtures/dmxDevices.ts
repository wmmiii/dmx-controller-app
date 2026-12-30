import {
  ArtnetDmxOutput,
  SacnDmxOutput,
  SerialDmxOutput,
} from '@dmx-controller/proto/output_pb';
import { Project } from '@dmx-controller/proto/project_pb';

type DmxOutput = SerialDmxOutput | SacnDmxOutput | ArtnetDmxOutput;

function getDmxFixtureAndDefinition(
  project: Project,
  output: DmxOutput,
  fixtureId: bigint,
) {
  const fixture = output.fixtures[fixtureId.toString()];
  const definition =
    project.fixtureDefinitions?.dmxFixtureDefinitions[
      fixture.fixtureDefinitionId.toString()
    ];
  return { fixture, definition };
}

export function getDmxFixtureChannels(
  project: Project,
  output: DmxOutput,
  fixtureId: bigint,
) {
  const { fixture, definition } = getDmxFixtureAndDefinition(
    project,
    output,
    fixtureId,
  );
  const mode = definition?.modes[fixture.fixtureMode];
  return Object.values(mode?.channels || []).map((c) => c.type);
}

export function getDmxFixturePatterns(
  project: Project,
  output: DmxOutput,
  fixtureId: bigint,
): { [patternId: string]: string } {
  const { fixture, definition } = getDmxFixtureAndDefinition(
    project,
    output,
    fixtureId,
  );
  return Object.fromEntries(
    Object.entries(definition?.patterns ?? {})
      .filter(([, pattern]) => fixture.fixtureMode in pattern.modeChannels)
      .map(([id, pattern]) => [id, `${definition?.name}: ${pattern.name}`]),
  );
}
