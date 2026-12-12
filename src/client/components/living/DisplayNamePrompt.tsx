import { useEffect, useId, useRef, useState } from "react";
import { normalizeDisplayName, type DisplayName } from "../../../shared/protocol";
import { saveDisplayName } from "../../lib/display-name";
import { useCopy } from "../../ui/copy";

export function DisplayNamePrompt({ onSave, onCancel }: {
  onSave: (name: DisplayName) => void;
  onCancel: () => void;
}) {
  const { t } = useCopy();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} className="lr-name-dialog" aria-labelledby={id}
      onCancel={event => { event.preventDefault(); onCancel(); }}>
      <form onSubmit={event => {
        event.preventDefault();
        const name = normalizeDisplayName(value);
        if (!name || !saveDisplayName(name)) {
          setInvalid(true);
          return;
        }
        onSave(name);
      }}>
        <label id={id} htmlFor={`${id}-input`}>{t("host.name")}</label>
        <input id={`${id}-input`} autoFocus autoComplete="nickname" maxLength={96}
          value={value} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={event => { setValue(event.target.value); setInvalid(false); }} />
        {invalid && <p id={`${id}-error`} role="alert">{t("host.nameError")}</p>}
        <div>
          <button type="button" className="lr-btn" onClick={onCancel}>{t("common.cancel")}</button>
          <button type="submit" className="lr-btn is-primary">{t("host.nameSave")}</button>
        </div>
      </form>
    </dialog>
  );
}
