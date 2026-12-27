import {
  JSX,
  PropsWithChildren,
  createContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  addBeatSample,
  setBpm,
  subscribeToBeatSamplingState,
} from '../system_interfaces/beat';

export const BeatContext = createContext({
  setBpm: (_bpm: number) => {},
  addBeatSample: () => {},
  sampling: false,
});

export function BeatProvider({ children }: PropsWithChildren): JSX.Element {
  const [sampling, setSampling] = useState(false);
  const samplingHandle = useRef<number | undefined>(undefined);

  // Listen for beat sampling state changes from the Rust backend
  useEffect(
    () =>
      subscribeToBeatSamplingState(() => {
        setSampling(true);
        clearTimeout(samplingHandle.current);
        samplingHandle.current = setTimeout(() => {
          setSampling(false);
        }, 3_000);
      }),
    [],
  );

  return (
    <BeatContext.Provider
      value={{
        setBpm,
        addBeatSample,
        sampling,
      }}
    >
      {children}
    </BeatContext.Provider>
  );
}
