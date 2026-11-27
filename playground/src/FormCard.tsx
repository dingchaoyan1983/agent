import { useState } from "react";
import { cancelForm, replyForm } from "./api.ts";
import { buildAnswer, SUPPORTED_TYPES, type Draft, type FormField } from "./form.ts";
import type { PendingForm } from "./reply.ts";

export function FormCard({
  form,
  sessionId,
  onDone,
  onError,
}: {
  form: PendingForm;
  sessionId: string;
  onDone: (formId: string) => void;
  onError: (err: unknown) => void;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const answerable = form.fields.every((f) => SUPPORTED_TYPES.has(f.type));

  const set = (key: string, value: unknown) => setDraft((d) => ({ ...d, [key]: value }));

  const submit = async () => {
    const built = buildAnswer(form.fields, draft);
    if (!built.ok) {
      setProblem(built.problems.join("；"));
      return;
    }
    setPending(true);
    setProblem(null);
    try {
      await replyForm(sessionId, form.id, built.answer);
      onDone(form.id);
    } catch (err) {
      onError(err);
      setPending(false);
    }
  };

  const cancel = async () => {
    setPending(true);
    setProblem(null);
    try {
      await cancelForm(sessionId, form.id);
      onDone(form.id);
    } catch (err) {
      onError(err);
      setPending(false);
    }
  };

  return (
    <fieldset className="form-card">
      <legend>{form.title ?? "agent 的问题"}</legend>
      {form.fields.map((field) => (
        <FieldInput
          key={field.key}
          formId={form.id}
          field={field}
          value={draft[field.key]}
          onChange={(v) => set(field.key, v)}
        />
      ))}
      {!answerable && <p>此表单包含暂不支持的字段，只能取消。</p>}
      {problem && <p role="alert">{problem}</p>}
      <div className="form-actions">
        <button onClick={submit} disabled={pending || !answerable}>
          提交回答
        </button>
        <button onClick={cancel} disabled={pending}>
          取消表单
        </button>
      </div>
    </fieldset>
  );
}

function FieldInput({
  formId,
  field,
  value,
  onChange,
}: {
  formId: string;
  field: FormField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const [text, setText] = useState("");
  const name = `${formId}-${field.key}`;
  const header = (
    <>
      <div>{field.title ?? field.key}</div>
      {field.description && <small>{field.description}</small>}
    </>
  );

  if (!SUPPORTED_TYPES.has(field.type)) {
    return (
      <div className="form-field">
        {header}
        <p>暂不支持的类型：{field.type}</p>
      </div>
    );
  }

  switch (field.type) {
    case "boolean":
      return (
        <div className="form-field">
          {header}
          <label>
            <input type="radio" name={name} checked={value === true} onChange={() => onChange(true)} /> 是
          </label>
          <label>
            <input type="radio" name={name} checked={value === false} onChange={() => onChange(false)} /> 否
          </label>
        </div>
      );
    case "integer":
    case "number":
      return (
        <div className="form-field">
          {header}
          <input
            type="number"
            step={field.type === "integer" ? 1 : "any"}
            value={typeof value === "number" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </div>
      );
    case "multiselect": {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="form-field">
          {header}
          {field.options.map((o) => (
            <label key={o.value}>
              <input
                type="checkbox"
                checked={selected.includes(o.value)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))
                }
              />{" "}
              {o.label ?? o.value}
            </label>
          ))}
        </div>
      );
    }
    default:
      return (
        <div className="form-field">
          {header}
          {field.options.map((o) => (
            <label key={o.value}>
              <input
                type="radio"
                name={name}
                checked={value === o.value}
                onChange={() => {
                  setText("");
                  onChange(o.value);
                }}
              />{" "}
              {o.label ?? o.value}
              {o.description && <small> {o.description}</small>}
            </label>
          ))}
          {(field.custom || field.options.length === 0) && (
            <input
              type="text"
              placeholder={field.options.length ? "其他（自定义）" : "请输入"}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onChange(e.target.value);
              }}
            />
          )}
        </div>
      );
  }
}
