import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../utils';

interface DialogProps {
  title: string;
  icon?: ReactNode;
  /** Buttons at the bottom, the main one last. */
  footer: ReactNode;
  /** Escape, or a cancel button. The parent removes the dialog. */
  onClose: () => void;
  /** Return, or a button of type `submit`. */
  onSubmit?: () => void;
  /** Keeps the dialog open while its work is under way. */
  busy?: boolean;
  /** A short question: read out in full, and a click outside cancels it. */
  question?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A native modal dialog: the browser keeps the focus inside, makes the window
 * behind it inert and handles Escape. Put `data-autofocus` on the control that
 * gets the focus first.
 */
export default function Dialog({
  title,
  icon,
  footer,
  onClose,
  onSubmit,
  busy = false,
  question = false,
  className,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement) {
        opener.focus();
      }
    };
  }, []);

  return createPortal(
    <dialog
      ref={ref}
      role={question ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={question ? bodyId : undefined}
      className={cn('dialog', className)}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          onClose();
        }
      }}
      onClose={(event) => {
        // Chromium closes the dialog on a second Escape without asking.
        if (event.currentTarget.open) {
          return;
        }
        if (busy) {
          event.currentTarget.showModal();
        } else {
          onClose();
        }
      }}
      onMouseDown={(event) => {
        if (question && !busy && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      {/* flex-auto, not flex-1: WebKit gives a zero basis no height in a box as tall as its content. */}
      <form
        className="flex min-h-0 flex-auto flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit?.();
        }}
      >
        <div className="flex items-center gap-3 px-6 pt-5">
          {icon}
          <h2 id={titleId} className="min-w-0 text-[16px] font-semibold leading-snug">
            {title}
          </h2>
        </div>
        <div id={bodyId} className="min-h-0 flex-auto overflow-y-auto px-6 pb-5 pt-2 text-[var(--text-2)]">
          {children}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-6 py-3.5">
          {footer}
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
