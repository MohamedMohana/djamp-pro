import { Fragment, type ReactNode } from 'react';
import { cn } from '../../utils';

/** A path, address or module name: left-to-right in every language, on the side where the text starts. */
export default function Code({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <bdi dir="ltr" className={cn('font-mono text-[12.5px] rtl:text-right', className)}>
      {children}
    </bdi>
  );
}

/** A path or address that may be long: it wraps after a slash where it can. */
export function LongCode({ text, className }: { text: string; className?: string }) {
  return (
    <Code className={cn('[overflow-wrap:anywhere]', className)}>
      {text.split('/').map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </Code>
  );
}
