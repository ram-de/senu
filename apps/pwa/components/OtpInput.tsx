"use client";
import { useRef, useState } from "react";

/**
 * Six Martian-Mono coin-slot cells (DESIGN §6 / step-2). A single hidden input
 * captures keystrokes + paste; the cells render the digits with a maroon focus
 * ring on the active slot. Auto-advances; auto-submits on the 6th digit.
 */
export function OtpInput({
  value,
  onChange,
  onComplete,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onComplete?: (v: string) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);

  function handle(raw: string) {
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    onChange(digits);
    if (digits.length === 6) onComplete?.(digits);
  }

  const cells = Array.from({ length: 6 }, (_, i) => value[i] ?? "");
  const activeIndex = Math.min(value.length, 5);

  return (
    <div
      className="otp-cells"
      onClick={() => ref.current?.focus()}
      role="group"
      aria-label="6-digit code"
    >
      {cells.map((digit, i) => (
        <div
          key={i}
          className={`otp-cell${focused && i === activeIndex ? " focus" : ""}`}
          data-testid={`otp-cell-${i}`}
        >
          {digit}
        </div>
      ))}
      <input
        ref={ref}
        className="otp-hidden-input"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d*"
        maxLength={6}
        value={value}
        disabled={disabled}
        aria-label="Enter the 6-digit code"
        onChange={(e) => handle(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
    </div>
  );
}
