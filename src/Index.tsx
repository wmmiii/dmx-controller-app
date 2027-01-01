import { exit } from '@tauri-apps/plugin-process';
import clsx from 'clsx';
import { JSX, useContext, useState } from 'react';
import {
  BiDownload,
  BiFile,
  BiInfoCircle,
  BiMenu,
  BiRedo,
  BiUndo,
  BiUpload,
} from 'react-icons/bi';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';

import styles from './Index.module.css';
import { Button, ControllerButton, IconButton } from './components/Button';
import { ControllerPanel } from './components/ControllerPanel';
import { DisplayVisualizer } from './components/DisplayVisualizer';
import { DmxUniverseVisualizer } from './components/DmxUniverseVisualizer';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Modal } from './components/Modal';
import { Popover } from './components/Popover';
import { Spacer } from './components/Spacer';
import { WledVisualizer } from './components/WledVisualizer';
import { ControllerContext } from './contexts/ControllerContext';
import { DialogContainerContext } from './contexts/DialogContainerContext';
import { ProjectContext } from './contexts/ProjectContext';
import { redoProject, undoProject } from './system_interfaces/project';
import { getActivePatch } from './util/projectUtils';
import { sortedEntries } from './util/sortUtils';

export default function Index(): JSX.Element {
  const { connectedDevices, panelOpen, setPanelOpen } =
    useContext(ControllerContext);
  const { setContainer: setDialogContainer } = useContext(
    DialogContainerContext,
  );
  const { project, downloadProject, openProject, newProject, undoState } =
    useContext(ProjectContext);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const patch = getActivePatch(project);

  const [menuOpen, setMenuOpen] = useState(false);
  const [showNewProjectDialog, setShowNewProjectDialog] = useState(false);

  const menuItems = [
    {
      title: 'Live',
      onSelect: () => navigate('/live'),
    },
    {
      title: 'Autopilot',
      onSelect: () => navigate('/autopilot'),
    },
    {
      title: 'Timecoded Show',
      onSelect: () => navigate('/timecoded'),
    },
    { type: 'separator' },
    {
      title: 'Patch',
      onSelect: () => navigate('/patch'),
    },
    {
      title: 'Assets',
      onSelect: () => navigate('/assets'),
    },
    { type: 'separator' },
    {
      title: 'Project Settings',
      onSelect: () => navigate('/project'),
    },
    {
      title: 'New Project',
      icon: <BiFile />,
      onSelect: () => setShowNewProjectDialog(true),
    },
    {
      title: 'Save As',
      icon: <BiDownload />,
      onSelect: downloadProject,
    },
    {
      title: 'Open',
      icon: <BiUpload />,
      onSelect: openProject,
    },
    { type: 'separator' },
    {
      title: 'About',
      icon: <BiInfoCircle />,
      onSelect: () => navigate('/about'),
    },
    {
      type: 'separator' as const, // Type-madness.
    },
    {
      title: 'Exit',
      onSelect: async () => {
        try {
          await exit(0);
        } catch (e) {
          console.error(e);
        }
      },
    },
  ];

  return (
    <div className={styles.wrapper}>
      {showNewProjectDialog && (
        <Modal
          title="New Project"
          onClose={() => setShowNewProjectDialog(false)}
          bodyClass={styles.newProject}
          blocking
          footer={
            <>
              <Button onClick={() => setShowNewProjectDialog(false)}>
                Cancel
              </Button>
              <Button
                variant="warning"
                onClick={async () => {
                  await newProject();
                  setShowNewProjectDialog(false);
                }}
              >
                Don't save
              </Button>
              <Button
                variant="primary"
                onClick={async () => {
                  await downloadProject();
                  await newProject();
                  setShowNewProjectDialog(false);
                }}
              >
                Save first
              </Button>
            </>
          }
        >
          <p>
            Would you like to save your current project before creating a new
            one? Any unsaved changes will be lost.
          </p>
        </Modal>
      )}
      <header data-tauri-drag-region>
        <h1>DMX Controller App</h1>
        <Popover
          open={menuOpen}
          onOpenChange={setMenuOpen}
          arrow={false}
          className={styles.dropdown}
          popover={
            <>
              {menuItems.map((item, index) => {
                if (item.type === 'separator') {
                  return <hr key={index} />;
                }
                return (
                  <button
                    key={index}
                    className={styles.item}
                    onClick={() => {
                      item.onSelect?.();
                      setMenuOpen(false);
                    }}
                  >
                    <div className={styles.icon}>{item.icon}</div>
                    {item.title}
                  </button>
                );
              })}
            </>
          }
        >
          <IconButton
            className={clsx(styles.menu, { [styles.open]: menuOpen })}
            title="menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <BiMenu />
          </IconButton>
        </Popover>
        {sortedEntries(patch.outputs)
          .filter(([_, output]) => output.enabled)
          .map(([outputId, output], i) => {
            switch (output.output.case) {
              case 'sacnDmxOutput':
              case 'artnetDmxOutput':
              case 'serialDmxOutput':
                return (
                  <DmxUniverseVisualizer
                    key={i}
                    dmxOutputId={BigInt(outputId)}
                  />
                );
              case 'wledOutput':
                return (
                  <WledVisualizer key={i} wledOutputId={BigInt(outputId)} />
                );
              // DDP outputs don't render directly - they consume virtual displays
              case 'ddpOutput':
              default:
                return null;
            }
          })}
        <DisplayVisualizer />
        {Object.keys(patch.outputs).length === 0 && (
          <div className={styles.message}>
            The patch "{patch.name}" has no registered outputs.
            {!pathname.startsWith('/patch') && (
              <>
                Visit the <Link to="/patch">Patch page</Link> to add some.
              </>
            )}
          </div>
        )}
        <Spacer />
        <div className={styles.message}>{undoState.undoDescription}</div>
        <IconButton
          title="Undo"
          onClick={undoProject}
          disabled={!undoState.canUndo}
        >
          <BiUndo />
        </IconButton>
        <IconButton
          title="Redo"
          onClick={redoProject}
          disabled={!undoState.canRedo}
        >
          <BiRedo />
        </IconButton>
        <ControllerButton
          title="Midi Controller"
          iconOnly={true}
          midiState={connectedDevices.length > 0 ? 'active' : 'inactive'}
          onClick={() => setPanelOpen((open) => !open)}
        />
      </header>
      <main>
        <ErrorBoundary>
          <div className={styles.content}>
            <Outlet />
            <div ref={setDialogContainer} className={styles.dialogs} />
          </div>
          <ControllerPanel
            className={clsx(styles.controllerPanel, {
              [styles.open]: panelOpen,
            })}
          />
        </ErrorBoundary>
      </main>
    </div>
  );
}
