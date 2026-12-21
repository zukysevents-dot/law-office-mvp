"use client";

import { useEffect, useRef } from "react";

/**
 * Header checkbox that ticks / unticks every `input[name]` checkbox of the
 * form it sits in and mirrors their state (all / none / some). The row
 * checkboxes stay uncontrolled server-rendered inputs.
 */
export function SelectAllCheckbox({
  name,
  label,
  className,
}: {
  /** `name` of the row checkboxes it controls. */
  name: string;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);

  // No dependency list on purpose: after a server action the rows change
  // without a change event, so the state is re-read on every render.
  useEffect(() => {
    const box = ref.current;
    const form = box?.form;
    if (!box || !form) {
      return;
    }
    const rows = () =>
      Array.from(form.elements).filter(
        (element): element is HTMLInputElement =>
          element instanceof HTMLInputElement &&
          element.type === "checkbox" &&
          element.name === name,
      );
    const sync = () => {
      const all = rows();
      const checked = all.filter((row) => row.checked).length;
      box.checked = all.length > 0 && checked === all.length;
      box.indeterminate = checked > 0 && checked < all.length;
    };
    const onChange = (event: Event) => {
      if (event.target === box) {
        for (const row of rows()) {
          row.checked = box.checked;
        }
      }
      sync();
    };
    sync();
    form.addEventListener("change", onChange);
    return () => form.removeEventListener("change", onChange);
  });

  return (
    <input
      ref={ref}
      type="checkbox"
      defaultChecked
      aria-label={label}
      title={label}
      className={className}
    />
  );
}
