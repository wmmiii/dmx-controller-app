import { clone } from '@bufbuild/protobuf';
import { type Color, ColorSchema } from '@dmx-controller/proto/color_pb';
import { Wheel, rgbaToHsva } from '@uiw/react-color';
import clsx from 'clsx';
import { useRef } from 'react';

import { overflowGlowStyle, parseHexColor, rgbwToHex } from '../util/colorUtil';

import styles from './ColorPicker.module.css';
import { NumberInput, TextInput } from './Input';
import { Slider } from './Slider';

interface ColorPickerProps {
  className?: string;
  color: Color;
  onChange: (color: Color) => void;
  onFinalize: (color: Color) => void;
  hideWhite?: boolean;
}

export function ColorPicker({
  className,
  color,
  onChange,
  onFinalize,
  hideWhite,
}: ColorPickerProps) {
  const pickedRef = useRef<Color | null>(null);
  const { red, green, blue, white = 0 } = color;
  const { h, s } = rgbaToHsva({
    r: red * 255,
    g: green * 255,
    b: blue * 255,
    a: 1,
  });

  const withChange = (change: Partial<Color>): Color =>
    Object.assign(clone(ColorSchema, color), change);

  return (
    <div className={clsx(className, styles.picker)}>
      <Wheel
        className={styles.wheel}
        width={150}
        height={150}
        // Brightness belongs to the dimmer, so the wheel always picks at full value.
        color={{ h, s, v: 100, a: 1 }}
        onChange={({ rgb }) => {
          pickedRef.current = withChange({
            red: rgb.r / 255,
            green: rgb.g / 255,
            blue: rgb.b / 255,
          });
          onChange(pickedRef.current);
        }}
        // The wheel has no drag-end event, and drags can end outside of it.
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onLostPointerCapture={() => {
          if (pickedRef.current) {
            onFinalize(pickedRef.current);
            pickedRef.current = null;
          }
        }}
      />
      <div
        className={styles.preview}
        title="Color preview"
        style={overflowGlowStyle(
          (red + white) * 255,
          (green + white) * 255,
          (blue + white) * 255,
        )}
      />
      {!hideWhite && (
        <div className={styles.white}>
          White
          <Slider
            className={styles.slider}
            title="White"
            value={Math.round(white * 255)}
            min={0}
            max={255}
            onChange={(value) => onChange(withChange({ white: value / 255 }))}
            onFinalize={(value) =>
              onFinalize(withChange({ white: value / 255 }))
            }
          />
        </div>
      )}
      <div
        className={styles.channels}
        onKeyDown={(e) => {
          // Escape reverts the field rather than closing the popover.
          if (e.key === 'Escape') {
            e.stopPropagation();
          }
        }}
      >
        <ChannelInput
          label="R"
          title="Red"
          value={red}
          onChange={(red) => onChange(withChange({ red }))}
          onFinalize={(red) => onFinalize(withChange({ red }))}
        />
        <ChannelInput
          label="G"
          title="Green"
          value={green}
          onChange={(green) => onChange(withChange({ green }))}
          onFinalize={(green) => onFinalize(withChange({ green }))}
        />
        <ChannelInput
          label="B"
          title="Blue"
          value={blue}
          onChange={(blue) => onChange(withChange({ blue }))}
          onFinalize={(blue) => onFinalize(withChange({ blue }))}
        />
        {!hideWhite && (
          <ChannelInput
            label="W"
            title="White"
            value={white}
            onChange={(white) => onChange(withChange({ white }))}
            onFinalize={(white) => onFinalize(withChange({ white }))}
          />
        )}
      </div>
      <div className={styles.hex}>
        <span className={styles.hexLabel}>Hex</span>
        <TextInput
          className={styles.hexInput}
          title="Hex"
          // Rounded like the channel inputs so both show the same color.
          value={rgbwToHex(
            Math.round(red * 255) / 255,
            Math.round(green * 255) / 255,
            Math.round(blue * 255) / 255,
            0,
          )}
          onChange={(text) => {
            const rgb = parseHexColor(text);
            if (rgb) {
              onFinalize(withChange({ ...rgb, white: 0 }));
            }
          }}
        />
      </div>
    </div>
  );
}

interface ChannelInputProps {
  label: string;
  title: string;
  value: number;
  onChange: (value: number) => void;
  onFinalize: (value: number) => void;
}

function ChannelInput({
  label,
  title,
  value,
  onChange,
  onFinalize,
}: ChannelInputProps) {
  return (
    <div className={styles.channel}>
      {label}
      <NumberInput
        className={styles.channelInput}
        title={title}
        mode="dmx"
        normalized
        value={value}
        onChange={onChange}
        onFinalize={onFinalize}
      />
    </div>
  );
}
