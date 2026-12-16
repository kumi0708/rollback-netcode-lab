import { useState, type ReactNode } from 'react';
import { describeInput } from '../game/input/input';
import { TICK_MS } from '../game/simulation/constants';
import type { SimEvent } from '../game/simulation/events';
import { formatHash, type StateSummary } from '../game/state/layout';
import { classify } from '../netcode/rollback/diff';
import { ENGINE_LABEL, type NetMethod, type RollbackEvent } from '../netcode/interfaces/types';
import { useLab } from './context';
import { Segmented, Toggle } from './controls';

const EMPTY = '—';
const ms = (v: number | null, digits = 0): string => (v === null || !Number.isFinite(v) ? EMPTY : `${v.toFixed(digits)} ms`);
const micro = (total: number, n: number): string => {
  if (n === 0) return EMPTY;
  const us = (total / n) * 1000;
  return us < 1 ? '<1 µs' : `${us.toFixed(us < 10 ? 1 : 0)} µs`;
};

type Tab = 'metrics' | 'events' | 'tick';

export function Info() {
  const { s, t } = useLab();
  const [tab, setTab] = useState<Tab>('metrics');
  const [seen, setSeen] = useState(s.selectedTick);
  if (seen !== s.selectedTick) {
    // タイムラインで選んだtickは、すぐ詳細に出す。ログから選んだときはログを開いたままにする
    setSeen(s.selectedTick);
    if (s.selectedTick !== null && tab === 'metrics') setTab('tick');
  }
  return (
    <section className="info" data-testid="info">
      <Segmented
        label={t('metrics.title')}
        testId="info-tabs"
        value={tab}
        options={[
          { value: 'metrics', label: t('panel.metrics') },
          { value: 'events', label: t('panel.events') },
          { value: 'tick', label: t('info.tick') },
        ]}
        onChange={setTab}
      />
      <div className="info-body">{tab === 'metrics' ? <Metrics /> : tab === 'events' ? <EventLog /> : <TickDetail />}</div>
    </section>
  );
}

function Metrics() {
  const { lab, s, t } = useLab();
  const methods = (['delay', 'rollback'] as const).filter((m) => lab.viewClient(m));
  if (methods.length === 0) return <p className="empty">{EMPTY}</p>;
  const trace = lab.experiment?.trace ?? null;
  const c = s.settings.conditions;
  const online = lab.match !== null;

  const row = (label: string, cell: (m: NetMethod) => ReactNode, id?: string): ReactNode => (
    <tr key={label}>
      <th scope="row">{label}</th>
      {methods.map((m) => (
        <td key={m} data-testid={id ? `metric-${id}-${m}` : undefined}>
          {cell(m)}
        </td>
      ))}
    </tr>
  );
  const group = (label: string, note?: string): ReactNode => (
    <tr className="group">
      <th colSpan={methods.length + 1} scope="colgroup">
        {label}
        {note && <small>{note}</small>}
      </th>
    </tr>
  );
  const st = (m: NetMethod) => lab.viewClient(m)!.stats;
  const net = (m: NetMethod) => lab.networkTotals(m);
  // 条件を変えた直後も今の値が読めるよう、直近60tickだけを平均する
  const inputLatency = (m: NetMethod): number | null => {
    const client = lab.viewClient(m)!;
    if (!trace) return st(m).inputLatencyCount ? (st(m).inputLatencySum / st(m).inputLatencyCount) * TICK_MS : null;
    let sum = 0;
    let n = 0;
    for (let tick = client.head - 1; tick >= Math.max(0, client.head - 60); tick--) {
      const rec = client.record(tick);
      if (!rec) break;
      sum += rec.clock - trace.captureClock(tick);
      n++;
    }
    return n ? (sum / n) * TICK_MS : null;
  };
  const rb = (m: NetMethod, f: () => ReactNode): ReactNode => (m === 'rollback' ? f() : EMPTY);

  return (
    <table className="metrics">
      <thead>
        <tr>
          <td />
          {methods.map((m) => (
            <th key={m} scope="col">
              {t(`method.${m}.short`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {group(t('metrics.group.input'))}
        {row(`${t('metrics.inputSim')} ${t('metrics.theory')}`, (m) => ms((m === 'delay' ? s.resolvedDelay : online ? lab.match!.terms.inputDelay : s.settings.rollbackInputDelay) * TICK_MS))}
        {row(`${t('metrics.inputSim')} ${t('metrics.measured')}`, (m) => <b>{ms(inputLatency(m))}</b>, 'input')}
        {row(t('metrics.inputRender'), (m) => {
          const r = lab.renderLatency.get(m);
          return r && r.count > 10 ? ms(r.sum / r.count) : EMPTY;
        })}
        {row(t('metrics.stall'), (m) => `${ms(st(m).stallTicks * TICK_MS)} / ${st(m).stallCount}`, 'stall')}
        {row(t('metrics.current'), (m) => lab.viewClient(m)!.head, 'head')}
        {row(t('metrics.confirmed'), (m) => lab.viewClient(m)!.confirmedThrough, 'confirmed')}

        {group(t('metrics.group.rollback'))}
        {row(t('metrics.rollbacks'), (m) => rb(m, () => <b>{st(m).rollbackCount}</b>), 'rollbacks')}
        {row(t('metrics.depth'), (m) => rb(m, () => `${st(m).lastRollback} / ${st(m).maxRollback} tick`))}
        {row(t('metrics.resim'), (m) => rb(m, () => st(m).resimulatedTicks))}
        {row(t('metrics.mismatch'), (m) =>
          rb(m, () => {
            const n = st(m).predictionsChecked;
            return n === 0 ? EMPTY : t('metrics.samples', { n, m: st(m).predictionMismatches, p: ((st(m).predictionMismatches / n) * 100).toFixed(1) });
          }),
        )}
        {row(t('metrics.correction'), (m) => rb(m, () => `${st(m).lastCorrection.toFixed(1)} / ${st(m).maxCorrection.toFixed(1)}`))}
        {row(t('metrics.hash'), (m) => {
          const client = lab.viewClient(m)!;
          const tick = Math.min(client.confirmedThrough, client.head - 1);
          const rec = client.record(tick);
          if (!rec) return EMPTY;
          if (!trace) return <code>{formatHash(rec.hash)}</code>;
          const ok = trace.referenceHash(tick) === rec.hash;
          return (
            <span className={ok ? 'good' : 'bad'} title={formatHash(rec.hash)}>
              {ok ? `✓ ${t('metrics.hashOk')}` : `✕ ${t('metrics.hashBad')}`}
            </span>
          );
        }, 'hash')}

        {group(t('metrics.group.network'))}
        {online && row(t('online.realRtt'), () => ms(lab.realRtt, 1))}
        {row(`${t('metrics.conditions')} ${t('metrics.set')}`, () => (online && !s.online.inject ? EMPTY : `${c.rtt / 2} ±${c.jitter} ms`))}
        {row(t('metrics.delivered'), (m) => {
          const n = net(m);
          return n && n.delivered ? ms(n.delaySumMs / n.delivered, 1) : EMPTY;
        })}
        {row(t('metrics.range'), (m) => {
          const n = net(m);
          return n && n.delivered ? `${n.delayMinMs.toFixed(0)}–${n.delayMaxMs.toFixed(0)} ms` : EMPTY;
        })}
        {row(t('metrics.packets'), (m) => {
          const n = net(m);
          return n ? `${n.sent} / ${n.lost} / ${n.resent}` : online ? `${lab.match!.sent} / ${EMPTY} / ${EMPTY}` : EMPTY;
        })}
        {row(t('metrics.reorder'), (m) => {
          const n = net(m);
          return n ? `${n.reordered} / ${n.duplicated}` : EMPTY;
        })}

        {group(t('metrics.group.cost'))}
        {row(t('metrics.simTime'), (m) => micro(st(m).simMs, st(m).simSamples))}
        {row(t('metrics.saveLoad'), (m) => rb(m, () => `${micro(st(m).saveMs, st(m).simSamples + st(m).resimulatedTicks)} / ${micro(st(m).loadMs, st(m).rollbackCount)}`))}
        {row(t('metrics.resimTime'), (m) => rb(m, () => micro(st(m).resimMs, st(m).rollbackCount)))}
        {row(t('metrics.fps'), () => `${lab.fps.toFixed(0)} fps / ${lab.frameMs.toFixed(1)} ms`)}
        {row(t('metrics.engine'), (m) => ENGINE_LABEL[lab.viewClient(m)!.engine].replace(/ (C\+\+|fallback|lockstep)/, ''))}
      </tbody>
    </table>
  );
}

const describeEvent = (e: SimEvent | null): string => {
  if (!e) return EMPTY;
  const who = e.player === 0 ? 'A' : e.player === 1 ? 'B' : '';
  return `${e.type.toUpperCase()}${who ? ` ${who}` : ''}${e.type === 'hit' ? ` HP${e.value}` : ''} t${e.tick}`;
};

function EventLog() {
  const { lab, s, t } = useLab();
  const [all, setAll] = useState(false);
  const events = lab.viewClient('rollback')?.rollbackEvents() ?? [];
  const list = [...events].reverse().filter((r) => all || r.correctionDistance >= 1 || r.changedEvents.length > 0);
  return (
    <div className="event-log">
      <Toggle label={t('events.filter')} checked={!all} onChange={(v) => setAll(!v)} />
      {list.length === 0 && <p className="empty">{t('events.empty')}</p>}
      <ol>
        {list.slice(0, 60).map((r) => {
          const kinds = classify(r.changedEvents, r.correctionDistance);
          const open = r.index === s.selectedRollback;
          return (
            <li key={r.index} className={open ? 'is-open' : ''} data-strong={r.changedEvents.length > 0}>
              <button type="button" aria-expanded={open} data-testid="rollback-event" onClick={() => lab.selectRollback(open ? null : r.index)}>
                <code>t{r.atClockTick}</code>
                <span>{(kinds.length ? kinds : (['none'] as const)).map((k) => t(`fix.${k}`)).join(' / ')}</span>
                <b>{t('events.ticks', { n: r.resimulatedTicks })}</b>
              </button>
              {open && <EventDetail r={r} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const hpText = (x: StateSummary): string => `A ${x.players[0].hp} · B ${x.players[1].hp}`;
const posText = (x: StateSummary, i: 0 | 1): string => `${x.players[i].x.toFixed(1)}, ${x.players[i].y.toFixed(1)}`;

function EventDetail({ r }: { r: RollbackEvent }) {
  const { lab, s, t } = useLab();
  const remote = (1 - (lab.viewClient('rollback')?.localPlayer ?? 0)) as 0 | 1;
  return (
    <div className="detail" data-testid="rollback-detail">
      <dl>
        <dt>{t('events.arrival')}</dt>
        <dd>{r.atClockTick}</dd>
        <dt>{t('events.late')}</dt>
        <dd>
          t{r.earliestMismatchTick} <code>{describeInput(r.actualInput)}</code>
        </dd>
        <dt>{t('tick.predictedInput')}</dt>
        <dd>
          <code>{describeInput(r.predictedInput)}</code>
        </dd>
        <dt>{t('events.restored')}</dt>
        <dd>state[{r.earliestMismatchTick}]</dd>
        <dt>{t('events.resimulated')}</dt>
        <dd>{t('events.range', { n: r.resimulatedTicks, a: r.earliestMismatchTick, b: r.previousHeadTick - 1 })}</dd>
        <dt>{t('events.cpu')}</dt>
        <dd>{r.cpuTimeMs > 0 ? `${(r.cpuTimeMs * 1000).toFixed(0)} µs` : EMPTY}</dd>
      </dl>
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">{t('events.before')}</th>
            <th scope="col">{t('events.after')}</th>
          </tr>
        </thead>
        <tbody>
          <tr className={hpText(r.before) !== hpText(r.after) ? 'changed' : ''}>
            <th scope="row">HP</th>
            <td>{hpText(r.before)}</td>
            <td>{hpText(r.after)}</td>
          </tr>
          <tr className={r.correctionDistance > 0 ? 'changed' : ''}>
            <th scope="row">{remote === 0 ? 'A' : 'B'} x, y</th>
            <td>{posText(r.before, remote)}</td>
            <td>{posText(r.after, remote)}</td>
          </tr>
          {r.changedEvents.map((d, i) => (
            <tr key={i} className="changed">
              <th scope="row">{i === 0 ? t('tick.events') : ''}</th>
              <td>{describeEvent(d.before)}</td>
              <td>{describeEvent(d.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.mode !== 'online' && (
        <button type="button" className="button small" onClick={() => lab.seek(r.atClockTick)}>
          {t('events.jump')}
        </button>
      )}
    </div>
  );
}

function TickDetail() {
  const { lab, s, t } = useLab();
  if (s.selectedTick === null) return <p className="empty">{t('info.select')}</p>;
  const tick = s.selectedTick;
  const trace = lab.experiment?.trace ?? null;
  const methods = (['delay', 'rollback'] as const).filter((m) => lab.viewClient(m));
  return (
    <div className="tick-detail" data-testid="tick-detail">
      <h3>{t('tick.title', { n: tick })}</h3>
      <div className="tick-columns">
        {methods.map((m) => {
          const client = lab.viewClient(m)!;
          const rec = client.record(tick);
          if (!rec) {
            return (
              <div key={m}>
                <h4>{t(`method.${m}.short`)}</h4>
                <p className="empty">{tick >= client.head ? t('tick.future') : t('tick.gone')}</p>
              </div>
            );
          }
          const me = client.localPlayer as 0 | 1;
          const confirmed = tick <= client.confirmedThrough;
          const ok = trace ? trace.referenceHash(tick) === rec.hash : null;
          return (
            <div key={m}>
              <h4>{t(`method.${m}.short`)}</h4>
              <dl>
                <dt>{t('tick.localInput')}</dt>
                <dd>
                  <code>{describeInput(rec.inputs[me])}</code>
                </dd>
                {m === 'rollback' && rec.wasPredicted && (
                  <>
                    <dt>{t('tick.predictedInput')}</dt>
                    <dd className={rec.mismatched ? 'bad' : ''}>
                      <code>{describeInput(rec.firstRemote)}</code>
                    </dd>
                  </>
                )}
                <dt>{t('tick.actualInput')}</dt>
                <dd>{rec.arrival < 0 ? t('tick.notArrived') : <code>{describeInput(rec.actualRemote)}</code>}</dd>
                <dt>{t('tick.executed')}</dt>
                <dd>
                  {t('transport.clock')} {rec.clock}
                </dd>
                <dt>{t('tick.arrived')}</dt>
                <dd>{rec.arrival < 0 ? t('tick.notArrived') : rec.arrival <= rec.clock ? t('tick.early', { c: rec.arrival }) : t('tick.arrival', { c: rec.arrival, d: rec.arrival - rec.clock })}</dd>
                <dt>{t('tick.resim')}</dt>
                <dd>{t('tick.times', { n: rec.resimulated })}</dd>
                <dt>{t('tick.hash')}</dt>
                <dd>
                  <code>{formatHash(rec.hash)}</code> {!confirmed ? <span className="warn">{t('tick.unconfirmed')}</span> : ok === null ? '' : <span className={ok ? 'good' : 'bad'}>{ok ? t('tick.match') : t('tick.mismatch')}</span>}
                </dd>
                <dt>{t('tick.hp')}</dt>
                <dd>
                  A {rec.hp[0]} · B {rec.hp[1]}
                </dd>
                <dt>{t('tick.pos')}</dt>
                <dd>
                  A {rec.pos[0].toFixed(1)}, {rec.pos[1].toFixed(1)} · B {rec.pos[2].toFixed(1)}, {rec.pos[3].toFixed(1)}
                </dd>
                <dt>{t('tick.events')}</dt>
                <dd>{rec.events.length ? rec.events.map(describeEvent).join(', ') : t('tick.none')}</dd>
              </dl>
            </div>
          );
        })}
      </div>
    </div>
  );
}

