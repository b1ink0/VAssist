import { useRef } from "react";
import { cn } from "../../utils/cn";
import { Tooltip } from "./Tooltip";

interface ColorPickerProps {
  value: string;
  onChange: (color: string) => void;
  onBlur?: () => void;
  "aria-label": string;
  disabled?: boolean;
  className?: string;
}

export default function ColorPicker({
  value,
  onChange,
  onBlur,
  disabled = false,
  className,
  "aria-label": label,
}: ColorPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span
      className={cn(
        "relative inline-flex h-6 w-6 align-middle shrink-0 items-center justify-center",
        className,
      )}
    >
      <Tooltip content={label}>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          className="h-4 w-4 shrink-0 rounded-full border border-current/20 shadow-sm transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:opacity-40"
          style={{ backgroundColor: value }}
          onClick={() => input.current?.click()}
        />
      </Tooltip>
      <input
        ref={input}
        type="color"
        value={value}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute h-px w-px opacity-0"
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </span>
  );
}
