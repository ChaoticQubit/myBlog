import { type ReactNode, useId } from "react";

export type ControlProps = { id: string; "aria-describedby"?: string };

type FieldProps = {
  label: string;
  hint?: string;
  className?: string;
  children: (control: ControlProps) => ReactNode;
};

/**
 * One labelled form control: a visible label tied to the control by for and id, the control
 * itself, and an optional one-line hint that the control points to with aria-describedby.
 * The id is generated here so a label can never drift from its control.
 */
export function Field({ label, hint, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const control: ControlProps = hintId ? { id, "aria-describedby": hintId } : { id };
  return (
    <div className={className ? `field ${className}` : "field"}>
      <label htmlFor={id}>{label}</label>
      {children(control)}
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A checkbox with its label after it and an optional hint, tied the same way as Field. */
export function CheckField({ label, hint, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const control: ControlProps = hintId ? { id, "aria-describedby": hintId } : { id };
  return (
    <div className={className ? `field field-check ${className}` : "field field-check"}>
      {children(control)}
      <label htmlFor={id}>{label}</label>
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
