import { createContext, useContext } from 'react';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** The title by default, so that the button says what it does. */
  confirmLabel?: string;
  tone?: 'default' | 'danger';
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

export const ConfirmContext = createContext<ConfirmFn | null>(null);

export function useConfirm(): ConfirmFn {
  const context = useContext(ConfirmContext);
  if (!context) {
    throw new Error('useConfirm must be used within a ConfirmProvider');
  }
  return context;
}
