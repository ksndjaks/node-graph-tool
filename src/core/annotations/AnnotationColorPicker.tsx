import { useEffect, useRef, useState } from 'react';
import { Check, Palette } from 'lucide-react';
import { useThemeStore } from '../store/theme';
import { ANNOTATION_COLOR_OPTIONS, getAnnotationColor } from './colors';
import { cx } from './cx';

export interface AnnotationColorPickerProps {
  value: string;
  onChange: (color: string) => void;
  align?: 'left' | 'right';
  buttonClassName?: string;
  label?: string;
}

export function AnnotationColorPicker({
  value,
  onChange,
  align = 'right',
  buttonClassName,
  label = '切换颜色',
}: AnnotationColorPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = getAnnotationColor(value);
  const isDark = useThemeStore((state) => state.theme) === 'dark';

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative nodrag nopan" onPointerDown={(event) => event.stopPropagation()}>
      <button
        type="button"
        className={cx(
          'flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-slate-200 bg-white/90 text-slate-500 shadow-sm transition hover:border-slate-300 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 dark:border-slate-600/80 dark:bg-slate-800/90 dark:text-slate-300 dark:hover:border-slate-500 dark:hover:text-slate-100',
          buttonClassName,
        )}
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((current) => !current)}
      >
        <span
          className="h-3.5 w-3.5 rounded-full border border-black/10 dark:border-white/25"
          style={{ backgroundColor: isDark ? selected.darkBackground : selected.background }}
        />
        <Palette className="absolute h-3 w-3 text-white mix-blend-difference" strokeWidth={2.4} />
      </button>

      {open && (
        <div
          className={cx(
            'absolute top-full z-50 mt-1.5 grid w-max grid-cols-6 gap-1.5 rounded-lg border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-900 dark:shadow-black/40',
            align === 'right' ? 'right-0' : 'left-0',
          )}
          role="group"
          aria-label="颜色选项"
        >
          {ANNOTATION_COLOR_OPTIONS.map((option) => {
            const isSelected = option.id === selected.id || option.background === value;
            return (
              <button
                key={option.id}
                type="button"
                className={cx(
                  'relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-900',
                  isSelected
                    ? 'border-slate-700 ring-1 ring-slate-700 dark:border-slate-100 dark:ring-slate-100'
                    : 'border-black/10 dark:border-white/25',
                )}
                style={{
                  backgroundColor: isDark ? option.darkBackground : option.background,
                  borderColor: !isSelected && isDark ? option.darkBorder : undefined,
                }}
                aria-label={option.label}
                aria-pressed={isSelected}
                title={option.label}
                onClick={() => {
                  onChange(option.background);
                  setOpen(false);
                }}
              >
                {isSelected && (
                  <Check
                    className={cx('h-3.5 w-3.5', isDark ? 'text-slate-100' : 'text-slate-800')}
                    strokeWidth={2.6}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
