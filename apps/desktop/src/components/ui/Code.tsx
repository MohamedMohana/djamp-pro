import type { ReactNode } from 'react';
import { cn } from '../../utils';

/** A path, address or module name: left-to-right in every language, on the side where the text starts. */
export default function Code({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <bdi dir="ltr" className={cn('font-mono text-[12.5px] rtl:text-right', className)}>
      {children}
    </bdi>
  );
}
