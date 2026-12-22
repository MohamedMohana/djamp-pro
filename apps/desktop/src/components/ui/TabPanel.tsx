import type { ReactNode } from 'react';
import { cn } from '../../utils';

interface TabPanelProps {
  idPrefix: string;
  active: string;
  /** For panels without a control of their own, so that the keyboard can scroll them. */
  focusable?: boolean;
  className?: string;
  children: ReactNode;
}

export default function TabPanel({ idPrefix, active, focusable, className, children }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel`}
      aria-labelledby={`${idPrefix}-tab-${active}`}
      tabIndex={focusable ? 0 : undefined}
      className={cn('rounded-xl outline-offset-4', className)}
    >
      {children}
    </div>
  );
}
