import type { Judge } from '../providers/types.js';
import type { Candidate, Verdict } from '../types.js';
import type { Cache } from './history.js';

/** Caches verdicts per (provider:model, newer, older) on disk, so re-runs and threshold sweeps are free. */
export class CachedJudge implements Judge {
  readonly name: string;
  private readonly file: string;
  private readonly data: Record<string, Verdict>;
  private dirty = 0;
  constructor(private readonly inner: Judge, id: string, private readonly cache: Cache) {
    this.name = inner.name;
    this.file = `verdicts-${id.replace(/[^\w.-]+/g, '-')}.json`;
    this.data = cache.get<Record<string, Verdict>>(this.file) ?? {};
  }
  has(t: number, o: number): boolean {
    return `${t}-${o}` in this.data;
  }
  async judge(c: Candidate): Promise<Verdict> {
    const k = `${c.target.number}-${c.other.number}`;
    const hit = this.data[k];
    if (hit) return hit;
    const v = await this.inner.judge(c);
    this.data[k] = v;
    if (++this.dirty % 20 === 0) this.save();
    return v;
  }
  save(): void {
    this.cache.set(this.file, this.data);
  }
}

