import { ControllerBindings_MidiChannel_InputType as InputType } from '@dmx-controller/proto/controller_pb';
import clsx from 'clsx';
import { JSX, useContext, useEffect, useState } from 'react';
import { BiPlus, BiRefresh, BiTrash, BiX } from 'react-icons/bi';

import {
  type ConnectedDevice,
  type ControlCommandType,
  ControllerContext,
  type ControllerListener,
  useControllerListener,
} from '../contexts/ControllerContext';
import { ProjectContext } from '../contexts/ProjectContext';
import {
  type ControllerChannel,
  GLOBAL_INPUTS,
  type IdentifiedBinding,
  type InputId,
  bindChannel,
  deleteBinding,
  findOverlappingBindings,
  getDeviceBindings,
  inputContextName,
  inputIdKey,
  inputName,
  requiredInputType,
} from '../external_controller/externalController';
import { MidiPortCandidate, listMidiInputs } from '../system_interfaces/midi';

import { Button, IconButton } from './Button';
import styles from './ControllerPanel.module.css';
import { Modal } from './Modal';
import { Tabs, TabsType } from './Tabs';
import { Toggle } from './Toggle';

const BINDINGS_TAB = 'bindings';
const CONNECT_TAB = 'connect';

interface ControllerPanelProps {
  className?: string;
}

export function ControllerPanel({
  className,
}: ControllerPanelProps): JSX.Element {
  const { connectedDevices, panelOpen } = useContext(ControllerContext);
  const [selectedTab, setSelectedTab] = useState(BINDINGS_TAB);

  const tabs: TabsType = {
    [BINDINGS_TAB]: {
      name: 'Input Bindings',
      contents: (
        <InputBindingsTab onConnect={() => setSelectedTab(CONNECT_TAB)} />
      ),
    },
    [CONNECT_TAB]: {
      name: 'Connect',
      contents: <ConnectTab />,
    },
  };
  for (const device of connectedDevices) {
    tabs[`device:${device.name}`] = {
      name: device.name,
      contents: <DeviceTab key={device.name} device={device} />,
    };
  }

  return (
    <div className={clsx(styles.panel, className)}>
      {panelOpen && (
        <Tabs
          className={styles.tabs}
          tabs={tabs}
          // The selected device may have disconnected.
          selectedTab={selectedTab in tabs ? selectedTab : CONNECT_TAB}
          setSelectedTab={setSelectedTab}
        />
      )}
    </div>
  );
}

interface PendingBinding {
  deviceBindingId: bigint;
  channel: ControllerChannel;
  type: InputType;
  id: InputId;
  replaces: IdentifiedBinding[];
}

interface InputBindingsTabProps {
  onConnect: () => void;
}

function InputBindingsTab({ onConnect }: InputBindingsTabProps): JSX.Element {
  const { project, getLatestProject, save } = useContext(ProjectContext);
  const { connectedDevices, availableBindings, addListener, removeListener } =
    useContext(ControllerContext);

  const [listeningKey, setListeningKey] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(
    null,
  );
  const [pendingRebind, setPendingRebind] = useState<PendingBinding | null>(
    null,
  );
  const isHighlighted = useHighlightedChannel();

  const inputs = [...availableBindings, ...GLOBAL_INPUTS];
  const listeningId = inputs.find((id) => inputIdKey(id) === listeningKey);

  useEffect(() => {
    if (!listeningId) {
      return;
    }

    const listener: ControllerListener = (
      _project,
      deviceBindingId,
      channel,
      _value,
      controlType,
    ) => {
      // 14-bit inputs are bound by their MSB, so keep waiting for it.
      if (controlType === 'lsb') {
        return;
      }

      // Faders send many messages, so don't wait for a render to stop listening.
      removeListener(listener);
      setListeningKey(null);

      const key = inputIdKey(listeningId);
      const type =
        controlType === null ? InputType.BINARY : InputType.CONTINUOUS;
      const requiredType = requiredInputType(listeningId);
      if (requiredType !== null && requiredType !== type) {
        const expected =
          requiredType === InputType.BINARY ? 'button' : 'slider';
        setError({ key, message: `Input must be a ${expected}!` });
        return;
      }

      const latestProject = getLatestProject();
      const replaces = findOverlappingBindings(
        latestProject,
        deviceBindingId,
        channel,
        listeningId,
      );
      if (replaces.some((b) => inputIdKey(b.id) === key)) {
        setError({ key, message: `${channel} is already bound to this!` });
      } else if (replaces.length > 0) {
        setPendingRebind({
          deviceBindingId,
          channel,
          type,
          id: listeningId,
          replaces,
        });
      } else {
        bindChannel(latestProject, deviceBindingId, channel, type, listeningId);
        save('Add MIDI binding.');
      }
    };

    addListener(listener);
    return () => removeListener(listener);
  }, [listeningId, addListener, removeListener, getLatestProject, save]);

  return (
    <div className={styles.contents}>
      {connectedDevices.length === 0 && (
        <div className={styles.notice}>
          Connect a controller to add bindings.
          <Button onClick={onConnect}>Connect</Button>
        </div>
      )}
      {inputs.map((id) => {
        const key = inputIdKey(id);
        const listening = key === listeningKey;
        return (
          <div key={key} className={styles.input}>
            <div className={styles.row}>
              <span className={styles.name}>{inputName(project, id)}</span>
              <Button
                icon={listening ? <BiX /> : <BiPlus />}
                variant={listening ? 'primary' : 'default'}
                disabled={connectedDevices.length === 0}
                onClick={() => {
                  setError(null);
                  setListeningKey(listening ? null : key);
                }}
              >
                {listening ? 'Move a controller input...' : 'Bind'}
              </Button>
            </div>
            {connectedDevices.map((device) =>
              getDeviceBindings(project, device.bindingId)
                .filter((b) => inputIdKey(b.id) === key)
                .map((binding) => (
                  <div
                    key={binding.inputBindingId}
                    className={clsx(styles.row, styles.binding, {
                      [styles.active]: isHighlighted(
                        device.bindingId,
                        binding.channel,
                      ),
                    })}
                  >
                    <span className={styles.name} title={device.name}>
                      {binding.channel}
                      {connectedDevices.length > 1 && (
                        <span className={styles.device}>{device.name}</span>
                      )}
                    </span>
                    <ActionSettings binding={binding} />
                    <DeleteBindingButton
                      deviceBindingId={device.bindingId}
                      inputBindingId={binding.inputBindingId}
                    />
                  </div>
                )),
            )}
            {error?.key === key && (
              <div className={styles.warning}>{error.message}</div>
            )}
          </div>
        );
      })}
      {pendingRebind && (
        <RebindDialog
          pending={pendingRebind}
          onClose={() => setPendingRebind(null)}
        />
      )}
    </div>
  );
}

function ActionSettings({
  binding: { type, action },
}: {
  binding: IdentifiedBinding;
}): JSX.Element | null {
  const { save } = useContext(ProjectContext);

  if (action.case !== 'tileStrengthAction') {
    return null;
  }

  if (type === InputType.CONTINUOUS) {
    return (
      <Toggle
        labels={{ left: 'Normal', right: 'Invert' }}
        value={action.value.invert}
        onChange={(v) => {
          action.value.invert = v;
          save('Toggle invert on MIDI binding.');
        }}
      />
    );
  }

  return (
    <Toggle
      labels={{ left: 'Toggle', right: 'Hold' }}
      value={action.value.hold}
      onChange={(v) => {
        action.value.hold = v;
        save('Toggle hold on MIDI binding.');
      }}
    />
  );
}

interface DeleteBindingButtonProps {
  deviceBindingId: bigint;
  inputBindingId: string;
}

function DeleteBindingButton({
  deviceBindingId,
  inputBindingId,
}: DeleteBindingButtonProps): JSX.Element {
  const { project, save } = useContext(ProjectContext);

  return (
    <IconButton
      title="Delete binding"
      variant="warning"
      onClick={() => {
        deleteBinding(project, deviceBindingId, inputBindingId);
        save('Remove MIDI binding.');
      }}
    >
      <BiTrash />
    </IconButton>
  );
}

interface RebindDialogProps {
  pending: PendingBinding;
  onClose: () => void;
}

function RebindDialog({ pending, onClose }: RebindDialogProps): JSX.Element {
  const { project, getLatestProject, save } = useContext(ProjectContext);
  const { deviceBindingId, channel, type, id, replaces } = pending;

  return (
    <Modal
      title="Controller Input Already Assigned"
      bodyClass={styles.rebind}
      blocking
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="warning"
            onClick={() => {
              bindChannel(
                getLatestProject(),
                deviceBindingId,
                channel,
                type,
                id,
              );
              save('Reassign MIDI binding.');
              onClose();
            }}
          >
            Reassign
          </Button>
        </>
      }
    >
      <p>This controller input is currently assigned to:</p>
      <ul>
        {replaces.map((b) => (
          <li key={b.inputBindingId}>
            <strong>{inputName(project, b.id)}</strong> (
            {inputContextName(project, b.id)})
          </li>
        ))}
      </ul>
      <p>
        Do you want to reassign it to <strong>{inputName(project, id)}</strong>?
      </p>
    </Modal>
  );
}

function ConnectTab(): JSX.Element {
  const { connectedDevices, connect, disconnect } =
    useContext(ControllerContext);
  const [candidates, setCandidates] = useState<MidiPortCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);

  const attempt = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    }
  };
  const refresh = () =>
    attempt(async () => setCandidates(await listMidiInputs()));

  useEffect(() => {
    refresh();
  }, [connectedDevices]);

  return (
    <div className={styles.contents}>
      <div className={styles.row}>
        <span className={styles.name}>
          Multiple controllers can be connected at once.
        </span>
        <IconButton title="Refresh devices" onClick={refresh}>
          <BiRefresh />
        </IconButton>
      </div>
      {candidates.map((candidate) => (
        <div key={candidate.id} className={styles.row}>
          <span className={styles.name}>{candidate.name}</span>
          {connectedDevices.some((d) => d.name === candidate.name) ? (
            <Button
              variant="warning"
              onClick={() => attempt(() => disconnect(candidate.name))}
            >
              Disconnect
            </Button>
          ) : (
            <Button onClick={() => attempt(() => connect(candidate))}>
              Connect
            </Button>
          )}
        </div>
      ))}
      {candidates.length === 0 && (
        <div className={styles.notice}>No MIDI devices found.</div>
      )}
      {error && <div className={styles.warning}>{error}</div>}
    </div>
  );
}

function DeviceTab({ device }: { device: ConnectedDevice }): JSX.Element {
  const { project } = useContext(ProjectContext);
  const [lastInput, setLastInput] = useState<{
    channel: ControllerChannel;
    value: number;
    controlType: ControlCommandType;
  } | null>(null);
  const isHighlighted = useHighlightedChannel();

  useControllerListener(
    (_project, deviceBindingId, channel, value, controlType) => {
      if (deviceBindingId === device.bindingId) {
        setLastInput({ channel, value, controlType });
      }
    },
  );

  const bindings = getDeviceBindings(project, device.bindingId);

  return (
    <div className={styles.contents}>
      <h3>Last input</h3>
      <div>
        {lastInput ? (
          <>
            {lastInput.channel}{' '}
            {lastInput.controlType && `(${lastInput.controlType})`}&nbsp;
            {lastInput.value}
          </>
        ) : (
          'None'
        )}
      </div>
      <h3>All bindings</h3>
      {bindings.length > 0 ? (
        <table className={styles.allBindings}>
          <thead>
            <tr>
              <th>Channel</th>
              <th>Location</th>
              <th>Description</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {bindings.map(({ inputBindingId, channel, id }) => (
              <tr
                key={inputBindingId}
                className={clsx(styles.binding, {
                  [styles.active]: isHighlighted(device.bindingId, channel),
                })}
              >
                <td>{channel}</td>
                <td>{inputContextName(project, id)}</td>
                <td>{inputName(project, id)}</td>
                <td>
                  <DeleteBindingButton
                    deviceBindingId={device.bindingId}
                    inputBindingId={inputBindingId}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div>No bindings</div>
      )}
    </div>
  );
}

/** Briefly highlights a channel as it receives input; CSS fades it back out. */
function useHighlightedChannel() {
  const [highlight, setHighlight] = useState<{
    deviceBindingId: bigint;
    channel: ControllerChannel;
  } | null>(null);

  useControllerListener((_project, deviceBindingId, channel) => {
    setHighlight({ deviceBindingId, channel });
    setTimeout(() => setHighlight(null), 10);
  });

  return (deviceBindingId: bigint, channel: ControllerChannel) =>
    highlight?.deviceBindingId === deviceBindingId &&
    highlight.channel === channel;
}
