import { Project } from '@dmx-controller/proto/project_pb';
import {
  DependencyList,
  Dispatch,
  JSX,
  SetStateAction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type ControllerChannel,
  type InputId,
  getOrCreateDeviceBindingId,
} from '../external_controller/externalController';
import {
  MidiPortCandidate,
  addConnectionStatusListener,
  addMidiListener,
  connectMidi,
  disconnectMidi,
  listMidiInputs,
  removeConnectionStatusListener,
  removeMidiListener,
} from '../system_interfaces/midi';

import { ProjectContext } from './ProjectContext';

export type ControlCommandType = 'msb' | 'lsb' | '7-bit' | null;

export interface ConnectedDevice {
  name: string;
  bindingId: bigint;
}

export type ControllerListener = (
  _project: Project,
  _bindingId: bigint,
  _channel: ControllerChannel,
  _value: number,
  _controlType: ControlCommandType,
) => void;

export const ControllerContext = createContext({
  connectedDevices: [] as ConnectedDevice[],
  connect: async (_candidate: MidiPortCandidate) => {},
  disconnect: async (_deviceName: string) => {},
  addListener: (_listener: ControllerListener) => {},
  removeListener: (_listener: ControllerListener) => {},
  panelOpen: false,
  setPanelOpen: (() => {}) as Dispatch<SetStateAction<boolean>>,
  // Inputs that the components on screen offer for binding, newest first.
  availableBindings: [] as InputId[],
  setAvailableBindings: (() => {}) as Dispatch<SetStateAction<InputId[]>>,
});

/** Offers inputs in the controller panel while the calling component is mounted. */
export function useAvailableBindings(ids: InputId[], deps: DependencyList) {
  const { setAvailableBindings } = useContext(ControllerContext);

  useEffect(() => {
    setAvailableBindings((prev) => [...ids, ...prev]);
    return () =>
      setAvailableBindings((prev) => prev.filter((id) => !ids.includes(id)));
  }, [setAvailableBindings, ...deps]);
}

export function useControllerListener(listener: ControllerListener) {
  const { addListener, removeListener } = useContext(ControllerContext);

  useEffect(() => {
    addListener(listener);
    return () => removeListener(listener);
  }, [addListener, removeListener, listener]);
}

interface ControllerProviderImplProps {
  children: React.ReactNode;
}

export function ControllerProvider({
  children,
}: ControllerProviderImplProps): JSX.Element {
  const { project, getLatestProject, loadCount, save } =
    useContext(ProjectContext);
  const projectRef = useRef<Project>(project);
  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  const [availableBindings, setAvailableBindings] = useState<InputId[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);

  const [connectedDevices, setConnectedDevices] = useState<ConnectedDevice[]>(
    [],
  );
  const connectedDevicesRef = useRef<ConnectedDevice[]>([]);
  useEffect(() => {
    connectedDevicesRef.current = connectedDevices;
  }, [connectedDevices]);

  const inputListeners = useRef<Array<ControllerListener>>([]);

  const connect = async (candidate: MidiPortCandidate) => {
    const { name } = candidate;
    const { deviceBindingId: bindingId, created } = getOrCreateDeviceBindingId(
      getLatestProject(),
      name,
    );
    if (created) {
      save(`Connect MIDI controller "${name}".`);
    }
    await connectMidi(candidate);

    setConnectedDevices((prev) =>
      prev.some((d) => d.name === name) ? prev : [...prev, { name, bindingId }],
    );
  };

  // The device stays registered so that its bindings apply when it reconnects.
  const disconnect = async (deviceName: string) => {
    await disconnectMidi({ id: '', name: deviceName });
    setConnectedDevices((prev) => prev.filter((d) => d.name !== deviceName));
  };

  // Auto-reconnect on load: any device in deviceNameToBinding is eligible
  useEffect(() => {
    (async () => {
      setConnectedDevices([]);

      const deviceNameToBinding =
        project.controllerBindings?.deviceNameToBinding ?? {};
      const knownNames = Object.keys(deviceNameToBinding);
      if (knownNames.length === 0) {
        return;
      }

      const availableDevices = await listMidiInputs();
      const newConnected: ConnectedDevice[] = [];

      for (const name of knownNames) {
        const candidate = availableDevices.find((c) => c.name === name);
        if (candidate) {
          await connectMidi(candidate);
          newConnected.push({ name, bindingId: deviceNameToBinding[name] });
        }
      }

      if (newConnected.length > 0) {
        setConnectedDevices(newConnected);
      }
    })();
  }, [loadCount]);

  // Listen for MIDI connection status changes from Tauri backend
  useEffect(() => {
    const listener = (deviceName: string, connected: boolean) => {
      if (!connected) {
        setConnectedDevices((prev) =>
          prev.filter((d) => d.name !== deviceName),
        );
        return;
      }

      const bindingId =
        project.controllerBindings?.deviceNameToBinding[deviceName];
      if (bindingId !== undefined) {
        setConnectedDevices((prev) => {
          if (prev.some((d) => d.name === deviceName)) {
            return prev;
          }
          return [...prev, { name: deviceName, bindingId }];
        });
      }
    };

    addConnectionStatusListener(listener);
    return () => removeConnectionStatusListener(listener);
  }, [project]);

  // Raw MIDI message processing with per-device MSB/LSB buffers
  useEffect(() => {
    const msbBuffers = new Map<string, Map<number, number>>();
    const lsbBuffers = new Map<string, Map<number, number>>();

    const listener = (deviceName: string, data: number[]) => {
      // Resolve bindingId for this device
      const device = connectedDevicesRef.current.find(
        (d) => d.name === deviceName,
      );
      if (!device) {
        return;
      }

      // Get or create per-device buffers
      if (!msbBuffers.has(deviceName)) {
        msbBuffers.set(deviceName, new Map());
      }
      if (!lsbBuffers.has(deviceName)) {
        lsbBuffers.set(deviceName, new Map());
      }
      const msbBuffer = msbBuffers.get(deviceName)!;
      const lsbBuffer = lsbBuffers.get(deviceName)!;

      const command = data[0];

      let value = data[2];
      let controlCommandType: ControlCommandType = null;

      // https://computermusicresource.com/MIDI.Commands.html
      // https://www.songstuff.com/recording/article/midi-message-format/
      if (command > 127 && command < 144) {
        // Note off.
        value /= 127;
      } else if (command > 143 && command < 160) {
        // Note on.
        value /= 127;
      } else if (command > 159 && command < 176) {
        // Pressure.
        value /= 127;
      } else if (command > 175 && command < 192) {
        // Control value.
        // https://nickfever.com/music/midi-cc-list
        if (data[1] < 32) {
          msbBuffer.set(data[1], data[2]);
          value = data[2] + (lsbBuffer.get(data[1] + 32) || 0) / 127;
          controlCommandType = 'msb';
        } else if (data[1] > 31 && data[1] < 64) {
          lsbBuffer.set(data[1], data[2]);
          const msb = msbBuffer.get(data[1] - 32);
          if (msb === undefined) {
            // Some devices put standalone 7-bit faders in the LSB range. By
            // convention 14-bit devices send the MSB first, so an LSB with no
            // MSB before it is most likely one of those.
            controlCommandType = '7-bit';
          } else {
            value = msb + data[2] / 127;
            controlCommandType = 'lsb';
          }
        }
        value /= 127;
      } else {
        console.error('Unrecognized MIDI command!', command);
        return;
      }

      // Copied because listeners may remove themselves.
      [...inputListeners.current].forEach((l) =>
        l(
          projectRef.current,
          device.bindingId,
          `${command}, ${data[1]}`,
          value,
          controlCommandType,
        ),
      );
    };

    addMidiListener(listener);

    return () => removeMidiListener(listener);
  }, [inputListeners, projectRef, connectedDevicesRef]);

  const addListener = useCallback((listener: ControllerListener) => {
    inputListeners.current.push(listener);
  }, []);
  const removeListener = useCallback((listener: ControllerListener) => {
    const index = inputListeners.current.indexOf(listener);
    if (index >= 0) {
      inputListeners.current.splice(index, 1);
    }
  }, []);

  return (
    <ControllerContext.Provider
      value={{
        connectedDevices,
        connect,
        disconnect,
        addListener,
        removeListener,
        panelOpen,
        setPanelOpen,
        availableBindings,
        setAvailableBindings,
      }}
    >
      {children}
    </ControllerContext.Provider>
  );
}
