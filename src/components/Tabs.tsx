import clsx from 'clsx';
import { JSX } from 'react';
import { BiPlus, BiTrash } from 'react-icons/bi';

import { selectable } from '../util/selectable';
import { Button } from './Button';
import styles from './Tabs.module.css';

type Tab = {
  name: React.ReactNode;
  contents: JSX.Element;
};

export type TabsType = {
  [key: string]:
    | Tab
    | (Tab & {
        onDelete: () => void;
        deleteTitle: string;
      });
};

type TabsBaseProps = {
  tabs: TabsType;
  selectedTab: string;
  setSelectedTab: (tab: string) => void;
  before?: React.ReactNode;
  after?: React.ReactNode;
  className?: string;
};

type TabsProps =
  | TabsBaseProps
  | (TabsBaseProps & {
      onNew: () => void;
      newLabel: string;
    });

export function Tabs(props: TabsProps) {
  const { tabs, selectedTab, setSelectedTab, before, after, className } = props;

  return (
    <div className={clsx(className, styles.wrapper)}>
      <div className={styles.header}>
        {before}
        <div className={styles.tabs}>
          {Object.keys(tabs).map((id) => {
            const tab = tabs[id];
            const selected = id === selectedTab;
            return (
              <div
                key={id}
                className={clsx(styles.tab, { [styles.selected]: selected })}
                {...selectable(() => setSelectedTab(id))}
              >
                {tab.name}
                {selected && 'onDelete' in tab && (
                  <Button
                    className={styles.delete}
                    title={tab.deleteTitle}
                    variant="warning"
                    onClick={tab.onDelete}
                  >
                    <BiTrash />
                  </Button>
                )}
              </div>
            );
          })}
          {'onNew' in props && (
            <div
              className={styles.tab}
              title={props.newLabel}
              {...selectable(props.onNew)}
            >
              <BiPlus />
            </div>
          )}
        </div>
        {after}
      </div>
      <div className={styles.contents}>{tabs[selectedTab]?.contents}</div>
    </div>
  );
}
