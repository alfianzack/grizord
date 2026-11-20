'use client';

export interface SegmentedProps<T extends string> {
  options: { id: T; label: string }[];
  value: T;
  onChange(v: T): void;
  /** Accessible name of the tablist. */
  label: string;
}

/** A full-width pill switch, like the Chat | Code switch in the Claude app. */
export function Segmented<T extends string>({ options, value, onChange, label }: SegmentedProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex w-full gap-0.5 rounded-lg bg-[var(--color-border)] p-0.5"
    >
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.id)}
            className={`flex-1 rounded-md px-3 py-1 text-xs font-medium ${
              on
                ? 'bg-[var(--color-bg)] text-[var(--color-text)] shadow-sm'
                : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
