import { create } from '@bufbuild/protobuf';
import { type Project, ProjectSchema } from '@dmx-controller/proto/project_pb';
import { NumberInputMode } from '@dmx-controller/proto/settings_pb';
import { invoke } from '@tauri-apps/api/core';
import {
  JSX,
  PropsWithChildren,
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  frontendReadyForUpdate,
  redoProject as redoProjectCommand,
  requestUpdate,
  saveProject as saveProjectCommand,
  subscribeToProjectUpdates,
  subscribeToUndoState,
  undoProject as undoProjectCommand,
  updateProject as updateProjectCommand,
} from '../system_interfaces/project';
import upgradeProject from '../util/projectUpgrader';

import { Loading } from '../components/fillers';

import styles from './ProjectContext.module.css';
import { useShortcuts } from './ShortcutContext';

let globalOpened = false;

type UndoState = {
  canUndo: boolean;
  canRedo: boolean;
  undoDescription: null | string;
  redoDescription: null | string;
};

export const ProjectContext = createContext({
  project: create(ProjectSchema, {}) as Project,
  // For async callbacks, whose captured `project` may have been replaced.
  getLatestProject: (): Project => create(ProjectSchema, {}),
  loadCount: 0,
  numberInputMode: NumberInputMode.PERCENT,
  save: (_changeDescription: string, _undoable?: boolean) => {},
  update: () => {},
  downloadProject: () => {},
  openProject: () => {},
  newProject: () => {},
  undoState: {
    canUndo: false,
    canRedo: false,
    undoDescription: null,
    redoDescription: null,
  } as UndoState,
});

export function ProjectProvider({ children }: PropsWithChildren): JSX.Element {
  const [project, setProject] = useState<Project | null>(null);
  const projectRef = useRef(project);

  const [loadCount, setLoadCount] = useState(0);
  const [isOpening, setIsOpening] = useState(false);

  // Update coalescing: drop intermediate updates when updates are queued rapidly
  const updateInFlightRef = useRef(false);
  const updatePendingRef = useRef(false);

  // Undo state from backend
  const [undoState, setUndoState] = useState({
    canUndo: false,
    canRedo: false,
    undoDescription: null as string | null,
    redoDescription: null as string | null,
  });

  // Keep projectRef in sync with state
  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  // Expose project globally for debugging purposes.
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const global = (window || globalThis) as any;
    global['project'] = project;
  }, [project]);

  // Subscribe to backend project updates with flow control.
  // The backend only sends updates when we signal ready, preventing MIDI
  // sliders from overwhelming the UI. We use RAF to sync with the display.
  useEffect(
    () =>
      subscribeToProjectUpdates((newProject, newLoadCount) => {
        // Use RAF to sync state update with display refresh
        requestAnimationFrame(() => {
          // Apply any project upgrades and set state
          upgradeProject(newProject);
          setProject(newProject);
          setLoadCount(newLoadCount);

          // Signal backend we're ready for the next update
          frontendReadyForUpdate();
        });
      }),
    [],
  );

  // Subscribe to undo state changes from backend
  useEffect(() => {
    return subscribeToUndoState((state) => {
      setUndoState({
        canUndo: state.can_undo,
        canRedo: state.can_redo,
        undoDescription: state.undo_description,
        redoDescription: state.redo_description,
      });
    });
  }, []);

  // Request initial project from backend
  useEffect(() => {
    if (globalOpened) {
      return;
    }
    globalOpened = true;

    requestUpdate().catch((err) => {
      console.error('Failed to request project update:', err);
    });
  }, []);

  // Update - sends to backend for rendering, no persistence
  // Uses coalescing: if updates come in while one is in flight,
  // only the latest update executes when the current one completes.
  const update = useCallback(() => {
    if (projectRef.current == null) {
      throw new Error('Tried to update without project loaded!');
    }

    // If an update is already in flight, mark that we have a pending update
    // (the latest state is always in projectRef.current)
    if (updateInFlightRef.current) {
      updatePendingRef.current = true;
      return;
    }

    // Send update to backend
    const sendUpdate = () => {
      updateInFlightRef.current = true;
      updateProjectCommand(projectRef.current!)
        .catch(() => {
          // A project that can't be sent would fail every later save too, so
          // fall back to the backend's last good copy.
          updatePendingRef.current = false;
          requestUpdate();
        })
        .then(() => {
          updateInFlightRef.current = false;

          // If another update came in while we were processing, send it now
          if (updatePendingRef.current) {
            updatePendingRef.current = false;
            sendUpdate();
          }
        });
    };

    sendUpdate();
  }, []);

  // Save - sends to backend with undo support and persistence
  const save = useCallback(
    async (changeDescription: string, undoable?: boolean) => {
      if (projectRef.current == null) {
        throw new Error('Tried to save without project loaded!');
      }
      // The save carries the latest state, so a queued update is redundant.
      updatePendingRef.current = false;
      try {
        await saveProjectCommand(
          projectRef.current,
          changeDescription,
          undoable !== false,
        );
      } catch {
        // Fall back to the backend's last good copy, as in update().
        requestUpdate();
      }
    },
    [],
  );

  // Keyboard shortcuts for undo/redo based on backend state
  useShortcuts(
    [
      ...(undoState.canUndo
        ? [
            {
              shortcut: { key: 'KeyZ', modifiers: ['ctrl'] },
              action: () => undoProjectCommand(),
              description: `Undo ${undoState.undoDescription ?? ''}`,
            },
          ]
        : []),
      ...(undoState.canRedo
        ? [
            {
              shortcut: { key: 'KeyZ', modifiers: ['ctrl', 'shift'] },
              action: () => redoProjectCommand(),
              description: `Redo ${undoState.redoDescription ?? ''}`,
            },
          ]
        : []),
    ] as Parameters<typeof useShortcuts>[0],
    [undoState, undoProjectCommand, redoProjectCommand],
  );

  const runWithLoading = useCallback(
    async (command: 'import_project' | 'new_project') => {
      setIsOpening(true);
      try {
        await invoke(command);
      } finally {
        setIsOpening(false);
      }
    },
    [],
  );

  if (project == null) {
    return (
      <div className={styles.loading}>
        <img src="./icon.svg" />
        <h1>Loading...</h1>
      </div>
    );
  }

  return (
    <ProjectContext.Provider
      value={{
        project: project,
        getLatestProject: () => projectRef.current ?? project,
        loadCount: loadCount,
        numberInputMode:
          project.settings?.numberInputMode ?? NumberInputMode.PERCENT,
        save: save,
        update: update,
        downloadProject: () => invoke('export_project'),
        openProject: () => runWithLoading('import_project'),
        newProject: () => runWithLoading('new_project'),
        undoState: undoState,
      }}
    >
      {children}
      {isOpening && <Loading />}
    </ProjectContext.Provider>
  );
}
