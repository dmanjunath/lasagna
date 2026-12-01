import { useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Modal } from '../uikit';

export const RENAME_FAILED = "Couldn't rename the scenario. Try again.";

/** The name field, and what went wrong when a save did not go through. */
export function RenameBody({ name, onName, error }: { name: string; onName: (name: string) => void; error: boolean }) {
  return (
    <div className="space-y-4">
      <Field label="Name">
        <Input value={name} maxLength={120} onChange={(e) => onName(e.target.value)} />
      </Field>
      {error && <Alert tone="negative">{RENAME_FAILED}</Alert>}
    </div>
  );
}

/**
 * "Rename scenario": the name in a field, saved only when it changed and is
 * not blank. A save that fails keeps the sheet open and says so.
 */
export function RenameModal({
  open,
  title,
  onSave,
  onClose,
}: {
  open: boolean;
  title: string;
  onSave: (title: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (open) {
      setName(title);
      setSaving(false);
      setError(false);
    }
  }, [open, title]);
  const next = name.trim();
  const can = next.length > 0 && next !== title && !saving;
  const save = async () => {
    if (!can) return;
    setSaving(true);
    setError(false);
    try {
      await onSave(next);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Rename scenario"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="primary" type="submit" form="scenario-rename" disabled={!can} loading={saving}>Save</Button>
        </>
      }
    >
      <form id="scenario-rename" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <RenameBody name={name} onName={setName} error={error} />
      </form>
    </Modal>
  );
}
