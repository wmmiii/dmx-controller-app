import { Dialog } from '@base-ui/react';
import clsx from 'clsx';
import { JSX, useContext, useEffect, useRef, useState } from 'react';
import { BiX } from 'react-icons/bi';

import { DialogContainerContext } from '../contexts/DialogContainerContext';
import { useShortcuts } from '../contexts/ShortcutContext';
import { IconButton } from './Button';
import styles from './Modal.module.css';
import { Spacer } from './Spacer';

interface ModalProps {
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  bodyClass?: string;
  footer?: React.ReactNode;
  fullScreen?: boolean;
  /** Covers the whole window, so nothing else can be used until it's resolved. */
  blocking?: boolean;
}

export function Modal({
  title,
  onClose,
  className,
  bodyClass,
  children,
  footer,
  fullScreen,
  blocking = false,
}: ModalProps): JSX.Element {
  const { container } = useContext(DialogContainerContext);
  const mainWrapperRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    let observer: ResizeObserver | null = null;

    const frameId = requestAnimationFrame(() => {
      const contentEle = mainRef.current;
      const mainEle = mainWrapperRef.current;
      if (!contentEle || !mainEle) {
        return;
      }

      const checkOverflow = () =>
        setOverflow(mainEle.scrollHeight > mainEle.clientHeight);
      observer = new ResizeObserver(checkOverflow);
      checkOverflow();

      observer.observe(contentEle);
      observer.observe(mainEle);
    });

    return () => {
      cancelAnimationFrame(frameId);
      observer?.disconnect();
    };
  }, []);

  useShortcuts(
    [
      {
        shortcut: { key: 'Escape' },
        action: onClose,
        description: `Close "${title}" modal.`,
      },
    ],
    [onClose, title],
  );

  return (
    // The header and controller panel stay usable around non-blocking dialogs, so
    // only the handlers below close it.
    <Dialog.Root open modal={blocking} disablePointerDismissal>
      <Dialog.Portal container={blocking ? undefined : container}>
        <Dialog.Backdrop
          className={clsx(styles.wrapper, { [styles.blocking]: blocking })}
        />
        <Dialog.Popup
          className={clsx(
            styles.modal,
            {
              [styles.fullScreen]: fullScreen,
              [styles.overflow]: overflow,
              [styles.blocking]: blocking,
            },
            className,
          )}
          initialFocus={() => {
            if (!footerRef.current) {
              return true;
            }
            const focusable = footerRef.current.querySelectorAll<HTMLElement>(
              'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            );
            return focusable[focusable.length - 1] ?? true;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onClose();
              e.stopPropagation();
              e.preventDefault();
            }
          }}
        >
          <div className={styles.header}>
            <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            <Spacer />
            <Dialog.Close
              render={
                <IconButton title="close" onClick={onClose}>
                  <BiX />
                </IconButton>
              }
            />
          </div>
          <Dialog.Description
            render={<div ref={mainWrapperRef} className={styles.mainWrapper} />}
          >
            <div ref={mainRef} className={clsx(bodyClass, styles.main)}>
              {children}
            </div>
          </Dialog.Description>
          {footer && (
            <div ref={footerRef} className={styles.footer}>
              {footer}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
