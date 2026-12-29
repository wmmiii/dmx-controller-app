import { ComponentProps, JSX, MouseEventHandler } from 'react';
import { SiMidi } from 'react-icons/si';

import clsx from 'clsx';
import styles from './Button.module.css';

interface BaseButtonProps {
  className?: string;
  /** Only omit when a wrapping component, such as a popover, supplies it. */
  onClick?: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  variant?: 'default' | 'primary' | 'warning';
}

interface ButtonProps
  extends
    BaseButtonProps,
    Omit<ComponentProps<'button'>, keyof BaseButtonProps> {
  icon?: JSX.Element;
  children: React.ReactNode;
}

export function Button({
  className,
  onClick,
  disabled,
  variant,
  icon,
  children,
  ...buttonProps
}: ButtonProps): JSX.Element {
  return (
    <button
      {...buttonProps}
      className={clsx(
        styles.baseButton,
        styles.button,
        classFromVariant(variant),
        className,
      )}
      onClick={(e) => {
        onClick?.(e);
        e.stopPropagation();
        e.preventDefault();
      }}
      disabled={disabled}
    >
      {icon && <div className={styles.icon}>{icon}</div>}
      {children}
    </button>
  );
}

type ControllerButtonProps = Omit<
  Omit<IconButtonProps, 'variant'>,
  'children' | 'onClick'
> & {
  onClick: () => void;
  midiState: 'inactive' | 'active' | 'mapping';
  iconOnly?: boolean;
};

export function ControllerButton(props: ControllerButtonProps) {
  return (
    <button
      className={clsx(
        styles.baseButton,
        styles.controllerButton,
        {
          [styles.active]: props.midiState === 'active',
          [styles.inactive]: props.midiState === 'inactive',
          [styles.mapping]: props.midiState === 'mapping',
        },
        props.className,
      )}
      onClick={(e) => {
        props.onClick();
        e.stopPropagation();
        e.preventDefault();
      }}
      disabled={props.disabled}
    >
      <div className={styles.icon}>
        <SiMidi />
      </div>
      {!props.iconOnly && props.title}
    </button>
  );
}

interface IconButtonProps
  extends
    BaseButtonProps,
    Omit<ComponentProps<'button'>, keyof BaseButtonProps> {
  title: string;
  children: JSX.Element;
}

export function IconButton({
  className,
  onClick,
  variant,
  disabled,
  title,
  children,
  ...buttonProps
}: IconButtonProps): JSX.Element {
  return (
    <button
      {...buttonProps}
      title={title}
      className={clsx(
        styles.baseButton,
        styles.iconButton,
        classFromVariant(variant),
        className,
      )}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function classFromVariant(variant: BaseButtonProps['variant']) {
  switch (variant) {
    case 'primary':
      return styles.primaryVariant;
    case 'warning':
      return styles.warningVariant;
    default:
      return styles.defaultVariant;
  }
}
