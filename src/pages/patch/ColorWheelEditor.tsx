import { create } from '@bufbuild/protobuf';
import {
  DmxFixtureDefinition_Channel_ColorWheelMapping,
  DmxFixtureDefinition_Channel_ColorWheelMapping_ColorWheelColorSchema,
} from '@dmx-controller/proto/dmx_pb';
import { useContext } from 'react';
import { BiPlus, BiTrash } from 'react-icons/bi';

import { Button, IconButton } from '../../components/Button';
import { ColorPicker } from '../../components/ColorPicker';
import { NumberInput, TextInput } from '../../components/Input';
import { Modal } from '../../components/Modal';
import { ProjectContext } from '../../contexts/ProjectContext';

interface ColorWheelEditorProps {
  wheel: DmxFixtureDefinition_Channel_ColorWheelMapping;
  onClose: () => void;
}

export function ColorWheelEditor({ wheel, onClose }: ColorWheelEditorProps) {
  const { save, update } = useContext(ProjectContext);
  return (
    <Modal
      title="Edit Color Wheel"
      onClose={onClose}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <table>
        <thead>
          <tr>
            <td>Value</td>
            <td>Color</td>
            <td>Name</td>
            <td></td>
          </tr>
        </thead>
        <tbody>
          {wheel.colors
            .filter((c) => c.color != null)
            .map((c, i) => (
              <tr key={i}>
                <td>
                  <NumberInput
                    mode="dmx"
                    value={c.value}
                    onChange={(value) => {
                      c.value = value;
                      update();
                    }}
                    onFinalize={(value) =>
                      save(`Change color wheel value to ${value}.`)
                    }
                  />
                </td>
                <td>
                  <ColorPicker
                    color={c.color!}
                    hideWhite
                    onChange={(color) => {
                      Object.assign(c.color!, color);
                      update();
                    }}
                    onFinalize={(color) => {
                      Object.assign(c.color!, color);
                      save('Update color wheel color.');
                    }}
                  />
                </td>
                <td>
                  <TextInput
                    value={c.name}
                    onChange={(value) => {
                      c.name = value;
                      save(`Change name of color on wheel to ${value};`);
                    }}
                  />
                </td>
                <td>
                  <IconButton
                    title={`Delete ${c.name}`}
                    variant="warning"
                    onClick={() => {
                      wheel.colors = wheel.colors.filter((color) => color != c);
                      save(`Deleted color ${c.name} from wheel.`);
                    }}
                  >
                    <BiTrash />
                  </IconButton>
                </td>
              </tr>
            ))}
          <tr>
            <td colSpan={4}>
              <Button
                icon={<BiPlus />}
                onClick={() => {
                  wheel.colors.push(
                    create(
                      DmxFixtureDefinition_Channel_ColorWheelMapping_ColorWheelColorSchema,
                      {
                        name: 'New color',
                        value: 255,
                        color: {
                          red: 1,
                          green: 1,
                          blue: 1,
                        },
                      },
                    ),
                  );
                  save('Added color to color wheel.');
                }}
              >
                Add color
              </Button>
            </td>
          </tr>
        </tbody>
      </table>
    </Modal>
  );
}
