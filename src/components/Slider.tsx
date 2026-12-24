import { Slider as BaseSlider } from '@base-ui/react/slider';
import clsx from 'clsx';

import styles from './Slider.module.css';

interface SliderProps<T extends number | [number, number]> {
  className?: string;
  title?: string;
  /** A pair of values selects a range. */
  value: T;
  onChange: (value: T) => void;
  onFinalize: (value: T) => void;
  min: number;
  max: number;
  step?: number;
  minStepsBetweenValues?: number;
}

export function Slider<T extends number | [number, number]>({
  className,
  title,
  value,
  onChange,
  onFinalize,
  min,
  max,
  step,
  minStepsBetweenValues,
}: SliderProps<T>) {
  return (
    <BaseSlider.Root
      className={clsx(className, styles.root)}
      value={value}
      onValueChange={(v) => onChange(v as T)}
      onValueCommitted={(v) => onFinalize(v as T)}
      min={min}
      max={max}
      step={step}
      minStepsBetweenValues={minStepsBetweenValues}
    >
      <BaseSlider.Control className={styles.control}>
        <BaseSlider.Track className={styles.track}>
          <BaseSlider.Indicator className={styles.indicator} />
          <BaseSlider.Thumb className={styles.thumb} aria-label={title} />
          {Array.isArray(value) && (
            <BaseSlider.Thumb className={styles.thumb} aria-label={title} />
          )}
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
