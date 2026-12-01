import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Field, Modal, Textarea } from '../uikit';
import { OptionMenu } from '../common/OptionMenu';
import { CREATE_BLOCKED, DEFAULT_SCENARIO_TITLE, START_FAILED_RETRY, SCENARIO_TEXT_MAX, limitLine, writeCopy, type WriteMode } from '../../lib/scenarios';
import type { ScenarioListResponse } from '../../lib/api';

/** A scenario the sheet can start from, with its ready versions newest first. */
export interface StartFromOption {
  planId: string;
  title: string;
  versions: number[];
}

/** What a new scenario or a fork can start from: the Default's latest, and each scenario at each ready version. */
export function startFromList(list: ScenarioListResponse): StartFromOption[] {
  const d = list.default;
  return [
    ...(d.status === 'ready' ? [{ planId: d.id, title: DEFAULT_SCENARIO_TITLE, versions: [d.version] }] : []),
    ...list.scenarios.filter((s) => s.readyVersions.length > 0).map((s) => ({ planId: s.id, title: s.title, versions: s.readyVersions })),
  ];
}

export interface StartPoint {
  planId: string;
  version: number;
}

export const START_FAILED = START_FAILED_RETRY;
const COUNTER_FROM = 450;

export function canSubmit(s: { text: string; submitting: boolean; blocked: boolean }): boolean {
  return !s.blocked && !s.submitting && s.text.trim().length > 0;
}

export function showCounter(length: number): boolean {
  return length >= COUNTER_FROM;
}

/** A write the server refused: the household's limit (the parent re-reads it), or anything else. */
export function rejectionOutcome(err: unknown): 'limit' | 'error' {
  return (err as { status?: number } | null)?.status === 429 ? 'limit' : 'error';
}

export interface WriteBodyProps {
  mode: WriteMode;
  text: string;
  onText: (text: string) => void;
  submitting: boolean;
  error: boolean;
  startFrom: StartFromOption[];
  from: StartPoint | null;
  onFrom: (from: StartPoint) => void;
  nextVersion: number;
  /** The latest ready version, which feedback builds on. */
  baseVersion: number | null;
  nextWriteAt: string | null;
  canCreate: boolean;
  /** Why the Default is not written yet, said under CREATE_BLOCKED. */
  waitingBody: string | null;
  textRef?: React.Ref<HTMLTextAreaElement>;
}

/**
 * The sheet's fields: "Start from" (new and fork), then the text. When the
 * household has used its writes, or a new scenario has no Default to start
 * from, the reason replaces the text box.
 */
// The ref comes off the props first: it is only handed to the textarea, and props that carry a ref may not be read in render.
export function WriteBody({ textRef, ...p }: WriteBodyProps) {
  const copy = writeCopy(p.mode, p.nextVersion, p.baseVersion);
  if (p.nextWriteAt) return <Alert tone="caution">{limitLine(p.nextWriteAt)}</Alert>;
  if (p.mode !== 'feedback' && !p.canCreate) {
    return (
      <Alert tone="caution" title={CREATE_BLOCKED}>
        {p.waitingBody}
      </Alert>
    );
  }
  const source = p.from ? p.startFrom.find((s) => s.planId === p.from!.planId) : undefined;
  // The menus have no disabled state, so they are locked by hand while the write starts.
  const lockWhile = p.submitting ? 'pointer-events-none opacity-60' : undefined;
  return (
    <div className="space-y-4">
      {p.mode !== 'feedback' && p.from && (
        <>
          <Field label="Start from" className={lockWhile}>
            <OptionMenu
              portal
              ariaLabel="Start from"
              value={p.from.planId}
              options={p.startFrom.map((s) => ({ value: s.planId, label: s.title }))}
              onChange={(planId) => {
                const next = p.startFrom.find((s) => s.planId === planId);
                if (next) p.onFrom({ planId: next.planId, version: next.versions[0] });
              }}
            />
          </Field>
          {source && source.versions.length > 1 && (
            <Field label="Version" className={lockWhile}>
              <OptionMenu
                portal
                ariaLabel="Version"
                value={String(p.from.version)}
                options={source.versions.map((v) => ({ value: String(v), label: `Version ${v}` }))}
                onChange={(v) => p.onFrom({ planId: source.planId, version: Number(v) })}
              />
            </Field>
          )}
        </>
      )}
      <Field
        label={copy.label}
        hint={showCounter(p.text.length) ? <span className="ui-tnum">{p.text.length} of {SCENARIO_TEXT_MAX}</span> : undefined}
      >
        <Textarea
          ref={textRef}
          rows={5}
          maxLength={SCENARIO_TEXT_MAX}
          value={p.text}
          disabled={p.submitting}
          placeholder={copy.placeholder}
          onChange={(e) => p.onText(e.target.value)}
        />
      </Field>
      {p.error && <Alert tone="negative">{START_FAILED}</Alert>}
    </div>
  );
}

export function WriteFooter(p: { mode: WriteMode; nextVersion: number; canSubmit: boolean; submitting: boolean; onCancel: () => void }) {
  return (
    <>
      <Button variant="ghost" onClick={p.onCancel} disabled={p.submitting}>Cancel</Button>
      <Button variant="primary" type="submit" form="scenario-write" disabled={!p.canSubmit && !p.submitting} loading={p.submitting}>
        {p.submitting ? 'Writing…' : writeCopy(p.mode, p.nextVersion, null).submit}
      </Button>
    </>
  );
}

/**
 * New scenario, Fork and Update with feedback: one sheet (a centered dialog,
 * a tray on a phone). Submitting starts the write and the parent closes the
 * sheet. A refusal keeps the text: the limit makes the parent re-read (and the
 * sheet then shows it), anything else says so inline.
 */
export function WriteModal({
  mode,
  open,
  startFrom,
  initialFrom,
  nextVersion,
  baseVersion,
  nextWriteAt,
  canCreate,
  waitingBody = null,
  onSubmit,
  onLimit,
  onClose,
}: {
  mode: WriteMode;
  open: boolean;
  startFrom: StartFromOption[];
  initialFrom: StartPoint | null;
  nextVersion: number;
  baseVersion: number | null;
  nextWriteAt: string | null;
  canCreate: boolean;
  waitingBody?: string | null;
  onSubmit: (req: { text: string; from: StartPoint | null }) => Promise<void>;
  onLimit: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [from, setFrom] = useState<StartPoint | null>(initialFrom);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const copy = writeCopy(mode, nextVersion, baseVersion);
  const blocked = !!nextWriteAt || (mode !== 'feedback' && !canCreate);

  // Each opening starts clean, from where the caller says.
  useEffect(() => {
    if (!open) return;
    setText('');
    setError(false);
    setSubmitting(false);
    setFrom(initialFrom);
    // After the Modal has placed its own focus.
    const t = window.setTimeout(() => textRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // A start point that arrives after the sheet opened (the caller was still loading).
  useEffect(() => {
    if (open && !from && initialFrom) setFrom(initialFrom);
  }, [open, initialFrom?.planId, initialFrom?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const ok = canSubmit({ text, submitting, blocked });
  const submit = async () => {
    if (!ok) return;
    setSubmitting(true);
    setError(false);
    try {
      await onSubmit({ text: text.trim(), from });
    } catch (err) {
      setSubmitting(false);
      if (rejectionOutcome(err) === 'limit') onLimit();
      else setError(true);
    }
  };

  return (
    <Modal
      open={open}
      onClose={submitting ? () => {} : onClose}
      title={copy.title}
      description={copy.context ?? undefined}
      footer={<WriteFooter mode={mode} nextVersion={nextVersion} canSubmit={ok} submitting={submitting} onCancel={onClose} />}
    >
      <form
        id="scenario-write"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <WriteBody
          mode={mode}
          text={text}
          onText={setText}
          submitting={submitting}
          error={error}
          startFrom={startFrom}
          from={from}
          onFrom={setFrom}
          nextVersion={nextVersion}
          baseVersion={baseVersion}
          nextWriteAt={nextWriteAt}
          canCreate={canCreate}
          waitingBody={waitingBody}
          textRef={textRef}
        />
      </form>
    </Modal>
  );
}
