import { useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import type { MemoryUpdateHistoryEntry, MemoryUpdateSnapshot } from "../types/adventure";

export function Field({
  label,
  children,
  style,
}: {
  label: string;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <label className="field" style={style}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function CheckboxField({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="check-field" style={disabled ? { opacity: 0.4 } : undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function formatNumberDraft(value: number): string {
  return String(Number.isFinite(value) ? value : 0);
}

/**
 * Number box that can be blank while you type. The text is kept in a local draft;
 * the saved number only changes when the draft is a valid number. When you leave
 * the box, the draft snaps back to the saved value.
 */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  disabled,
  className,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number | string;
  disabled?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState(formatNumberDraft(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatNumberDraft(value));
  }, [focused, value]);

  return (
    <input
      type="number"
      inputMode={step !== undefined && String(step).includes(".") ? "decimal" : undefined}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      className={className}
      value={draft}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        if (raw.trim() === "") return;
        const next = Number(raw);
        if (Number.isFinite(next)) onChange(next);
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    />
  );
}

/**
 * Comma-separated list box. The text you type is kept as-is while the box has focus,
 * so a trailing comma or space is not removed. The cleaned-up list is saved on every
 * change and the text is tidied when you leave the box.
 */
export function CommaListInput({
  values,
  onChange,
  placeholder,
  title,
  readOnly,
}: {
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  title?: string;
  readOnly?: boolean;
}) {
  const saved = commaList(values);
  const [draft, setDraft] = useState(saved);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(saved);
  }, [focused, saved]);

  return (
    <input
      value={draft}
      placeholder={placeholder}
      title={title}
      readOnly={readOnly}
      onChange={(event) => {
        setDraft(event.target.value);
        onChange(fromCommaList(event.target.value));
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    />
  );
}

/**
 * JSON editor. Saves as soon as the text is valid JSON, shows a visible error
 * message while it is not, and turns off iOS autocorrect/smart quotes, which
 * replace straight quotes with curly ones and break JSON.
 */
export function JsonTextarea<T>({
  value,
  onValidChange,
  rows = 6,
}: {
  value: T;
  onValidChange: (value: T) => void;
  rows?: number;
}) {
  const [draft, setDraft] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const saved = JSON.stringify(value, null, 2);

  useEffect(() => {
    if (!focused) {
      setDraft(saved);
      setError(null);
    }
  }, [focused, saved]);

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const text = event.target.value;
    setDraft(text);
    try {
      const parsed = JSON.parse(text) as T;
      setError(null);
      if (JSON.stringify(parsed, null, 2) !== saved) onValidChange(parsed);
    } catch (parseError) {
      const message = parseError instanceof Error ? parseError.message : "Invalid JSON";
      setError(/[“”‘’]/.test(text) ? `${message} (curly quotes found: JSON needs straight " quotes)` : message);
    }
  }

  return (
    <>
      <textarea
        rows={rows}
        value={draft}
        onChange={handleChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        aria-invalid={error !== null}
      />
      {error && <p className="notice" role="alert">Not saved yet: {error}</p>}
    </>
  );
}

export function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? <mark key={i} className="search-highlight">{part}</mark> : part,
      )}
    </>
  );
}

export function contentSnippet(content: string, query: string, context = 60): string {
  if (!query) return "";
  const idx = content.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return "";
  const start = Math.max(0, idx - context);
  const end = Math.min(content.length, idx + query.length + context);
  return (start > 0 ? "…" : "") + content.slice(start, end) + (end < content.length ? "…" : "");
}

export function commaList(value: string[]): string {
  return value.join(", ");
}

export function fromCommaList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function formatCompactTimestamp(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function UpdatedAtBadge({ value, label = "Updated" }: { value: string | undefined; label?: string }) {
  const timestamp = formatCompactTimestamp(value);
  if (!timestamp) return null;
  return (
    <span className="badge badge-updated" title={`${label}: ${timestamp}`}>
      {label} {timestamp}
    </span>
  );
}

export function TokenCountBadge({ count, title = "Estimated context tokens" }: { count: number; title?: string }) {
  return (
    <span className="badge badge-priority" title={`${title}: ${count.toLocaleString()}`}>
      {count.toLocaleString()} tokens
    </span>
  );
}

function snapshotMeta(snapshot: MemoryUpdateSnapshot | null): string {
  if (!snapshot) return "New memory item";
  const values = [
    snapshot.type,
    snapshot.memoryMode,
    snapshot.keys && snapshot.keys.length > 0 ? `${snapshot.keys.length} trigger${snapshot.keys.length === 1 ? "" : "s"}` : "",
    snapshot.state ? `state: ${snapshot.state}` : "",
  ].filter(Boolean);
  return values.join(" | ");
}

function snapshotText(snapshot: MemoryUpdateSnapshot | null): string {
  if (!snapshot) return "";
  const parts = [snapshot.content, snapshot.archivedFacts ? `Archived:\n${snapshot.archivedFacts}` : ""].filter(Boolean);
  return parts.join("\n\n");
}

function MemorySnapshotPane({ label, snapshot }: { label: string; snapshot: MemoryUpdateSnapshot | null }) {
  const text = snapshotText(snapshot);
  return (
    <div className="memory-history-pane">
      <strong>{label}</strong>
      <span className="muted">{snapshotMeta(snapshot)}</span>
      <pre>{text || "(empty)"}</pre>
    </div>
  );
}

export function MemoryUpdateHistory({ history }: { history: MemoryUpdateHistoryEntry[] | undefined }) {
  if (!history?.length) return null;
  const entries = [...history].reverse();
  return (
    <details className="brain-secondary-details item-secondary-details memory-history-details">
      <summary>Memory update history ({history.length})</summary>
      <div className="memory-history-list">
        {entries.map((entry) => (
          <article key={entry.id} className="memory-history-entry">
            <div className="memory-history-entry-heading">
              <strong>{entry.operation}</strong>
              <span className="muted">
                {formatCompactTimestamp(entry.updatedAt)}
                {entry.proposalId ? ` | proposal ${entry.proposalId}` : ""}
                {entry.sourceTurnId ? ` | source ${entry.sourceTurnId}` : ""}
              </span>
            </div>
            <div className="grid two memory-history-snapshots">
              <MemorySnapshotPane label="Previous" snapshot={entry.previous} />
              <MemorySnapshotPane label="After" snapshot={entry.next} />
            </div>
          </article>
        ))}
      </div>
    </details>
  );
}
