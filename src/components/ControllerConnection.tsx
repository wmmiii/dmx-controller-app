import { clone } from '@bufbuild/protobuf';
import {
  type InputBinding,
  InputBindingSchema,
  InputType,
  type TileStrengthAction,
} from '@dmx-controller/proto/controller_pb';
import { Project } from '@dmx-controller/proto/project_pb';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BiPlus, BiTrash } from 'react-icons/bi';

import {
  ControlCommandType,
  ControllerChannel,
  ControllerContext,
} from '../contexts/ControllerContext';
import { ProjectContext } from '../contexts/ProjectContext';
import {
  BindingContext,
  assignAction,
  deleteAction,
  findBinding,
  getActionDescription,
  getAllBindingsForAction,
  hasAction,
} from '../external_controller/externalController';

import { Button, ControllerButton, IconButton } from './Button';
import styles from './ControllerConnection.module.css';
import { Modal } from './Modal';
import { Toggle } from './Toggle';

interface ControllerConnectionProps {
  context: BindingContext;
  action: InputBinding;
  title: string;
  iconOnly?: boolean;
  requiredType?: 'slider' | 'button';
}

export function ControllerConnection({
  context,
  action,
  title,
  iconOnly,
  requiredType,
}: ControllerConnectionProps) {
  const { project } = useContext(ProjectContext);
  const { connectedDevices } = useContext(ControllerContext);

  const [showModal, setShowModal] = useState(false);

  const hasControllerMapping = useMemo(() => {
    return connectedDevices.some((d) =>
      hasAction(project, d.bindingId, action),
    );
  }, [project, connectedDevices, action]);

  if (connectedDevices.length === 0) {
    return null;
  }

  return (
    <>
      <ControllerButton
        title={title}
        iconOnly={iconOnly}
        midiState={hasControllerMapping ? 'active' : 'inactive'}
        onClick={() => setShowModal(true)}
      />

      {showModal && (
        <ControllerBindingModal
          context={context}
          action={action}
          title={title}
          requiredType={requiredType}
          onClose={() => setShowModal(false)}
        />
      )}
    </>
  );
}

interface ControllerBindingModalProps {
  context: BindingContext;
  action: InputBinding;
  title: string;
  requiredType?: 'slider' | 'button';
  onClose: () => void;
}

interface ConflictInfo {
  bindingId: bigint;
  channel: ControllerChannel;
  currentDescription: string;
}

function ControllerBindingModal({
  context,
  action,
  title,
  requiredType,
  onClose,
}: ControllerBindingModalProps) {
  const { project, save } = useContext(ProjectContext);
  const { connectedDevices, addListener, removeListener } =
    useContext(ControllerContext);

  const [bindings, setBindings] = useState<
    Array<{
      bindingId: bigint;
      channel: ControllerChannel;
      context: BindingContext;
      inputType: InputType;
    }>
  >([]);
  const [isAddingBinding, setIsAddingBinding] = useState(false);
  const [conflictInfo, setConflictInfo] = useState<ConflictInfo | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [highlight, setHighlight] = useState<ControllerChannel | null>(null);

  // Track the bindingId used during conflict resolution
  const pendingConflictBindingId = useRef<bigint | null>(null);

  // Load bindings on mount and when project changes
  useEffect(() => {
    const connectedBindingIds = new Set(
      connectedDevices.map((d) => d.bindingId),
    );
    const allBindings = getAllBindingsForAction(project, action)
      .filter((b) => connectedBindingIds.has(b.bindingId))
      .map((b) => {
        const binding = findBinding(project, b.bindingId, b.channel, b.context);
        return {
          ...b,
          inputType: binding?.inputType ?? InputType.UNSPECIFIED,
        };
      });
    setBindings(allBindings);
  }, [project, connectedDevices, action]);

  // Highlight effect when MIDI input is received
  useEffect(() => {
    const listener = (
      _project: Project,
      _bindingId: bigint,
      channel: ControllerChannel,
      _value: number,
      _cct: ControlCommandType,
    ) => {
      setHighlight(channel);
      setTimeout(() => {
        setHighlight(null);
      }, 10);
    };
    addListener(listener);

    return () => removeListener(listener);
  }, [addListener, removeListener]);

  // Listener for MIDI input during mapping — bindingId comes from the device
  useEffect(() => {
    if (isAddingBinding && connectedDevices.length > 0) {
      const listener = (
        project: Project,
        bindingId: bigint,
        channel: ControllerChannel,
        _value: number,
        cct: ControlCommandType,
      ) => {
        // 14-bit inputs are bound by their MSB, so keep waiting for it.
        if (cct === 'lsb') {
          return;
        }

        // Type validation
        if (cct != null && requiredType === 'button') {
          setError('Input must be a button!');
          setIsAddingBinding(false);
          return;
        }
        if (cct == null && requiredType === 'slider') {
          setError('Input must be a slider!');
          setIsAddingBinding(false);
          return;
        }

        // Check for conflicts
        const existing = findBinding(project, bindingId, channel, context);

        if (existing) {
          // Check if it's the same action
          const allBindings = getAllBindingsForAction(project, action);
          if (
            allBindings.some(
              (b) => b.bindingId === bindingId && b.channel === channel,
            )
          ) {
            setError('This channel is already bound to this action!');
            setIsAddingBinding(false);
            removeListener(listener);
            return;
          }

          // Channel is bound to a different action - show conflict modal
          const description = getActionDescription(
            project,
            project.activeScene,
            bindingId,
            channel,
          )!;
          pendingConflictBindingId.current = bindingId;
          setConflictInfo({
            bindingId,
            channel,
            currentDescription: description,
          });
          setIsAddingBinding(false);
          removeListener(listener);
          return;
        }

        // Add the binding
        // Set the inputType based on the controller input type
        const bindingToAssign = clone(InputBindingSchema, action);
        bindingToAssign.inputType =
          cct == null ? InputType.BINARY : InputType.CONTINUOUS;
        assignAction(project, bindingId, channel, bindingToAssign);
        save('Add MIDI binding.');
        setIsAddingBinding(false);

        removeListener(listener);
      };

      addListener(listener);
      return () => removeListener(listener);
    }
    return () => {};
  }, [
    isAddingBinding,
    connectedDevices,
    action,
    requiredType,
    project,
    save,
    addListener,
    removeListener,
  ]);

  if (connectedDevices.length === 0) {
    return null;
  }

  return (
    <>
      <Modal
        title={`MIDI Bindings: ${title}`}
        onClose={onClose}
        footer={<Button onClick={onClose}>Done</Button>}
      >
        {bindings
          .sort((a, b) => a.channel.localeCompare(b.channel))
          .map(({ bindingId, channel, inputType }) => {
            const binding = findBinding(project, bindingId, channel, context);
            const isTileStrength = binding?.action.case === 'tileStrength';
            const tileStrengthAction = isTileStrength
              ? (binding!.action.value as TileStrengthAction)
              : null;

            return (
              <div
                key={`${bindingId}-${channel}`}
                className={`${styles.bindingRow} ${highlight === channel ? styles.active : ''}`}
              >
                <span>{channel}</span>
                {isTileStrength && inputType === InputType.CONTINUOUS && (
                  <Toggle
                    labels={{ left: 'Normal', right: 'Invert' }}
                    value={tileStrengthAction?.invert ?? false}
                    onChange={(v) => {
                      if (binding && binding.action.case === 'tileStrength') {
                        (binding.action.value as TileStrengthAction).invert = v;
                        assignAction(project, bindingId, channel, binding);
                        save('Toggle invert on MIDI binding.');
                      }
                    }}
                  />
                )}
                {isTileStrength && inputType === InputType.BINARY && (
                  <Toggle
                    labels={{ left: 'Toggle', right: 'Hold' }}
                    value={tileStrengthAction?.hold ?? false}
                    onChange={(v) => {
                      if (binding && binding.action.case === 'tileStrength') {
                        (binding.action.value as TileStrengthAction).hold = v;
                        assignAction(project, bindingId, channel, binding);
                        save('Toggle hold on MIDI binding.');
                      }
                    }}
                  />
                )}
                <IconButton
                  title="Delete binding"
                  variant="warning"
                  onClick={() => {
                    deleteAction(project, bindingId, channel);
                    save('Remove MIDI binding.');
                  }}
                >
                  <BiTrash />
                </IconButton>
              </div>
            );
          })}
        {bindings.length === 0 && (
          <div className={styles.noBindings}>No MIDI bindings.</div>
        )}
        {error && <div className={styles.warning}>{error}</div>}
        <div className={styles.addBinding}>
          <Button
            icon={<BiPlus />}
            onClick={() => {
              setIsAddingBinding(true);
              setError(undefined);
            }}
            disabled={isAddingBinding}
          >
            {isAddingBinding ? 'Move a controller input...' : 'Add binding'}
          </Button>
        </div>
      </Modal>

      {conflictInfo && (
        <ConflictModal
          currentAction={conflictInfo.currentDescription}
          onReassign={() => {
            assignAction(
              project,
              conflictInfo.bindingId,
              conflictInfo.channel,
              action,
            );
            save('Reassign MIDI binding.');
            setConflictInfo(null);
            pendingConflictBindingId.current = null;
          }}
          onCancel={() => {
            setConflictInfo(null);
            pendingConflictBindingId.current = null;
          }}
        />
      )}
    </>
  );
}

interface ConflictModalProps {
  currentAction: string;
  onReassign: () => void;
  onCancel: () => void;
}

function ConflictModal({
  currentAction,
  onReassign,
  onCancel,
}: ConflictModalProps) {
  return (
    <Modal
      title="Controller Input Already Assigned"
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="warning" onClick={onReassign}>
            Reassign
          </Button>
        </>
      }
    >
      <p>
        This controller input is currently assigned to{' '}
        <strong>"{currentAction}"</strong>.
      </p>
      <p>Do you want to reassign it?</p>
    </Modal>
  );
}
