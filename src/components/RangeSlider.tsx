import { useEffect, useState } from 'react';

import { Slider } from './Slider';

interface RangeSliderProps {
  value: [number, number];
  onChange: (value: [number, number]) => void;
  min: number;
  max: number;
  step?: number;
  minStepsBetweenValues?: number;
}

export function RangeSlider({
  value,
  onChange,
  min,
  max,
  step,
  minStepsBetweenValues,
}: RangeSliderProps) {
  const [low, high] = value;
  const [draft, setDraft] = useState<[number, number]>([low, high]);

  useEffect(() => {
    setDraft([low, high]);
  }, [low, high]);

  return (
    <Slider
      value={draft}
      onChange={setDraft}
      onFinalize={onChange}
      min={min}
      max={max}
      step={step}
      minStepsBetweenValues={minStepsBetweenValues}
    />
  );
}
