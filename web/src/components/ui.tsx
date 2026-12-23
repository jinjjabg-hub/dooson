// 여러 화면이 같이 쓰는 작은 부품들.

import { useEffect, useRef, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";

export function Sheet({
  title,
  onClose,
  children,
  footer,
  tall,
  label,
}: {
  title?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tall?: boolean;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <>
      <div className="backdrop" onClick={onClose} />
      <div ref={ref} className={`sheet${tall ? " tall" : ""}`} role="dialog" aria-modal="true" aria-label={label ?? (typeof title === "string" ? title : undefined)}>
        <div className="sheet-handle" />
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기">
            <Icon name="x" />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </>
  );
}

export function Field({
  label,
  hint,
  error,
  state,
  tag,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  state?: "missing" | "unsure" | null;
  tag?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className={`field${state === "missing" ? " is-missing" : state === "unsure" ? " is-unsure" : ""}`}>
      <span className="label">
        {label}
        {state === "missing" && <span className="badge danger">못 들었어요</span>}
        {state === "unsure" && <span className="badge warn">확인해 주세요</span>}
        {tag}
      </span>
      {children}
      {error ? <div className="error">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </label>
  );
}

/** label 안에 넣지 않는 묶음(칩 고르기 등) */
export function Group({ label, state, children, hint }: { label: ReactNode; state?: "missing" | "unsure" | null; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="field" role="group">
      <span className="label">
        {label}
        {state === "missing" && <span className="badge danger">못 들었어요</span>}
        {state === "unsure" && <span className="badge warn">확인해 주세요</span>}
      </span>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" className="switch" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />;
}

export function SwitchRow({ title, sub, checked, onChange }: { title: ReactNode; sub?: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="switch-row">
      <div className="main">
        <div style={{ fontSize: 16, fontWeight: 600 }}>{title}</div>
        {sub && <div style={{ fontSize: 14, color: "var(--text-3)" }}>{sub}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={typeof title === "string" ? title : "켜기"} />
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Loading({ text }: { text?: string }) {
  return (
    <div className="loading-block" role="status">
      <div className="spinner" />
      {text && <div>{text}</div>}
    </div>
  );
}

export function ErrorBox({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="notice danger" role="alert">
      <Icon name="alert" />
      <div style={{ flex: 1 }}>
        {text}
        {onRetry && (
          <div>
            <button className="link-btn" onClick={onRetry}>
              다시 불러오기
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function Notice({ kind, icon, children }: { kind?: "warn" | "danger" | "ok" | "accent"; icon?: IconName; children: ReactNode }) {
  return (
    <div className={`notice${kind ? ` ${kind}` : ""}`}>
      {icon && <Icon name={icon} />}
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function ScreenHead({ title, sub, back, actions }: { title: ReactNode; sub?: ReactNode; back?: () => void; actions?: ReactNode }) {
  return (
    <header className="screen-head">
      {back && (
        <button className="icon-btn" onClick={back} aria-label="뒤로" style={{ marginLeft: -12 }}>
          <Icon name="left" />
        </button>
      )}
      <div className="grow">
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions}
    </header>
  );
}

/** 지우기처럼 되돌릴 수 없는 일 앞에서 한 번 더 묻는 창 */
export function ConfirmSheet({
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <div className="btn-row">
          <button className="btn big" onClick={onClose}>
            그만두기
          </button>
          <button
            className={`btn big ${danger ? "danger solid" : "primary"}`}
            onClick={async () => {
              await onConfirm();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      {body && <div style={{ fontSize: 16, color: "var(--text-2)" }}>{body}</div>}
    </Sheet>
  );
}
