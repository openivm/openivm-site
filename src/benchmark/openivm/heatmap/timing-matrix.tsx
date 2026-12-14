import type { ButtonHTMLAttributes, CSSProperties } from 'preact/compat';
import { heatStrength } from './metrics.js';
import type { TrendCommit } from './metrics.js';
import './timing-matrix.css';

const utcDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const utcClock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
export const commitStamp = (commit: TrendCommit) => `${utcDate.format(commit.at)} ${utcClock.format(commit.at)} UTC`;
export const timing = (value: number | undefined) => value === undefined ? '—' : `${value.toFixed(2)} s`;
export const signed = (value: number | undefined, unit: string) => value === undefined ? '—' :
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}${unit}`;
export const tone = (value: number | undefined) => value === undefined ? '' : value < 0 ? ' faster' : value > 0 ? ' slower' : '';

export function CommitHeader({ commit, selected, onClick }: { commit: TrendCommit; selected: boolean; onClick: (event: MouseEvent) => void }) {
  const local = commit.source === 'local';
  return <button type="button" className={`timing-commit${local ? ' timing-local' : ''}`} aria-pressed={selected}
    title={`${commit.label ? `${commit.label} · ` : ''}${commit.sha} · ${commitStamp(commit)}${local ? ' · Local snapshot' : ''}`} onClick={onClick}>
    {commit.label && <span className="timing-role">{commit.label}</span>}
    <time dateTime={new Date(commit.at).toISOString()}>{utcDate.format(commit.at)}<br />{utcClock.format(commit.at)}</time>
    <code>{commit.sha.slice(0, 7)}</code>{local && <small>Local</small>}
  </button>;
}

export function TimingCellButton({ change, extent, details, selected, failed, local, children, ...button }: ButtonHTMLAttributes<HTMLButtonElement> & {
  change: number | undefined; extent: number; details: string; selected: boolean; failed?: boolean; local?: boolean;
}) {
  return <button {...button} type="button" className={`timing-cell${tone(change)}${failed ? ' timing-failed' : ''}${local ? ' timing-local' : ''}`}
    data-selected={selected} title={details} aria-label={details} style={{ '--heat': `${heatStrength(change, extent)}%` } as CSSProperties}>{children}</button>;
}
