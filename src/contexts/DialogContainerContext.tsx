import { JSX, PropsWithChildren, createContext, useState } from 'react';

export const DialogContainerContext = createContext({
  container: null as HTMLElement | null,
  setContainer: (_container: HTMLElement | null) => {},
});

export function DialogContainerProvider({
  children,
}: PropsWithChildren): JSX.Element {
  const [container, setContainer] = useState<HTMLElement | null>(null);

  return (
    <DialogContainerContext.Provider value={{ container, setContainer }}>
      {children}
    </DialogContainerContext.Provider>
  );
}
