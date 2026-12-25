import type { StudioEditableField, StudioFieldValue, StudioOutboxField } from "./api";

export const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const isText = (value: unknown): value is string => typeof value === "string" && value.includes("\n");
const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** Same content, whatever the field type. Order does not matter in a list, because it stands for a set. */
export function sameValue(left: StudioFieldValue, right: StudioFieldValue): boolean {
  const key = (value: StudioFieldValue) => JSON.stringify(Array.isArray(value) ? [...value].sort() : value);
  return key(left) === key(right);
}

export type DiffLine = { kind: "same" | "removed" | "added"; text: string };
const MAX_CELLS = 250_000;

/** A line diff by longest common subsequence. Very long texts are shown as one block out and one block in. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const left = before.split("\n");
  const right = after.split("\n");
  const width = right.length + 1;
  if (left.length * right.length > MAX_CELLS) {
    return [...left.map((text) => ({ kind: "removed" as const, text })), ...right.map((text) => ({ kind: "added" as const, text }))];
  }
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      lengths[row * width + column] = left[row] === right[column]
        ? lengths[(row + 1) * width + column + 1]! + 1
        : Math.max(lengths[(row + 1) * width + column]!, lengths[row * width + column + 1]!);
    }
  }
  const lines: DiffLine[] = [];
  let row = 0;
  let column = 0;
  while (row < left.length || column < right.length) {
    if (row < left.length && column < right.length && left[row] === right[column]) {
      lines.push({ kind: "same", text: left[row]! });
      row += 1;
      column += 1;
    } else if (column >= right.length || (row < left.length && lengths[(row + 1) * width + column]! >= lengths[row * width + column + 1]!)) {
      lines.push({ kind: "removed", text: left[row]! });
      row += 1;
    } else {
      lines.push({ kind: "added", text: right[column]! });
      column += 1;
    }
  }
  return lines;
}

const SIGN = { same: " ", removed: "-", added: "+" } as const;
const TAG = { same: "span", removed: "del", added: "ins" } as const;

function TextDiff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="textdiff">
      {lineDiff(before, after).map((line, index) => {
        const Tag = TAG[line.kind];
        return <Tag key={index} className={`line ${line.kind}`}>{`${SIGN[line.kind]} ${line.text}\n`}</Tag>;
      })}
    </pre>
  );
}

function ListDiff({ before, after }: { before: string[]; after: string[] }) {
  return (
    <ul className="chips">
      {before.map((item) => (after.includes(item) ? <li key={item}>{item}</li> : <li key={item} className="removed"><del>{item}</del></li>))}
      {after.filter((item) => !before.includes(item)).map((item) => <li key={item} className="added"><ins>{item}</ins></li>)}
    </ul>
  );
}

/** One value, always as text. Markdown stays source: rendering it would let an author hide or fake content. */
export function FieldValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") return <>—</>;
  if (isList(value)) return value.length === 0 ? <>None</> : <ul className="chips">{value.map((item) => <li key={item}>{item}</li>)}</ul>;
  if (isText(value)) return <pre className="fieldtext">{value}</pre>;
  return <>{show(value)}</>;
}

/** Field-level change. A choice shows both values. A list or longer text shows what was added and removed. */
export function FieldDiff({ changes, label }: { changes: readonly { path: string; proposed: unknown; approved: unknown }[]; label: string }) {
  return (
    <table className="data" aria-label={label}>
      <thead><tr><th>Field</th><th>Proposed</th><th>Approved</th></tr></thead>
      <tbody>
        {changes.map(({ path, proposed, approved }) => (
          <tr key={path}>
            <td className="mono">{path}</td>
            {isList(proposed) && isList(approved) ? <td colSpan={2}><ListDiff before={proposed} after={approved} /></td>
              : isText(proposed) || isText(approved) ? <td colSpan={2}><TextDiff before={show(proposed)} after={show(approved)} /></td>
                : <><td className="mono">{show(proposed)}</td><td className="mono">{show(approved)}</td></>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Whether a proposal needs one row per field. A single choice reads better as before and after. */
export const hasTypedFields = (fields: readonly StudioOutboxField[] | undefined): fields is readonly StudioOutboxField[] => Boolean(fields && (fields.length > 1 || fields.some((field) => field.type !== "choice")));

export function ProposedFields({ fields }: { fields: readonly StudioOutboxField[] }) {
  const decided = fields.some((field) => field.approved !== undefined);
  return (
    <table className="data" aria-label="Proposed change">
      <thead><tr><th>Field</th><th>Now</th><th>{decided ? "Approved" : "Proposed"}</th></tr></thead>
      <tbody>
        {fields.map((field) => (
          <tr key={field.path}>
            <td className="mono">{field.path}</td>
            <td><FieldValue value={field.current} /></td>
            <td><FieldValue value={field.approved ?? field.proposed} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The input for one editable field. The server checks every value again. */
export function FieldEditor({ field, value, disabled, onChange }: { field: StudioEditableField; value: StudioFieldValue; disabled: boolean; onChange: (value: StudioFieldValue) => void }) {
  if (field.type === "string_list") {
    const selected = isList(value) ? value : [];
    // A label outside the set can be taken away, but not added again.
    const options = [...field.allowedValues, ...field.value.filter((item) => !field.allowedValues.includes(item))];
    return (
      <fieldset className="tags" disabled={disabled}>
        <legend className="mono">{field.path} <span>(at most {field.maxItems})</span></legend>
        {options.map((option) => {
          const checked = selected.includes(option);
          const blocked = !checked && (selected.length >= field.maxItems || !field.allowedValues.includes(option));
          return (
            <label key={option}>
              <input type="checkbox" checked={checked} disabled={blocked} onChange={() => onChange(checked ? selected.filter((item) => item !== option) : [...selected, option])} />
              {option}
            </label>
          );
        })}
      </fieldset>
    );
  }
  if (field.type === "text") {
    const text = String(value);
    return (
      <label>
        <span className="mono">{field.path}</span>
        <textarea className="input mono" rows={Math.min(16, Math.max(4, text.split("\n").length + 1))} maxLength={field.maxLength} value={text} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        <span>{field.format === "markdown" ? "Markdown source. " : ""}{text.length} of {field.maxLength} characters</span>
      </label>
    );
  }
  return (
    <label>
      <span className="mono">{field.path}</span>
      <select className="select" value={JSON.stringify(value)} disabled={disabled} onChange={(event) => onChange(JSON.parse(event.target.value) as StudioFieldValue)}>
        {field.allowedValues.map((option) => <option key={String(option)} value={JSON.stringify(option)}>{String(option)}</option>)}
      </select>
    </label>
  );
}
