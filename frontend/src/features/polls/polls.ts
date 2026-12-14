import { create } from 'zustand';
import { createHostChannel, isId, isObj, isText } from '@/features/room/hostChannel';

export const POLL_LIMITS = { question: 200, option: 80, minOptions: 2, maxOptions: 6 };
export const VOTE_TOPIC = 'lamma.vote'; // guest → host

export interface Poll {
  id: string;
  question: string;
  options: string[];
  counts: number[];
  open: boolean;
}

export const pollChannel = createHostChannel<{ poll: Poll | null }>(
  'lamma.poll',
  { poll: null },
  (v) => {
    if (!isObj(v)) return null;
    if (v.poll === null) return { poll: null };
    const poll = parsePoll(v.poll);
    return poll ? { poll } : null;
  },
);

const isCount = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 1e5;

export function parsePoll(v: unknown): Poll | null {
  if (!isObj(v)) return null;
  const { id, question, options, counts, open } = v;
  const { maxOptions, minOptions } = POLL_LIMITS;
  if (!isId(id) || !isText(question, POLL_LIMITS.question) || typeof open !== 'boolean')
    return null;
  if (!Array.isArray(options) || options.length < minOptions || options.length > maxOptions) {
    return null;
  }
  if (!options.every((o) => isText(o, POLL_LIMITS.option))) return null;
  if (!Array.isArray(counts) || counts.length !== options.length || !counts.every(isCount)) {
    return null;
  }
  return { id, question, options: options as string[], counts: counts as number[], open };
}

export function parseVote(v: unknown): { id: string; option: number } | null {
  if (!isObj(v) || v.t !== 'vote' || !isId(v.id) || !Number.isInteger(v.option)) return null;
  return { id: v.id, option: v.option as number };
}

/** Cleans the host's draft; null when it is not a valid poll yet. */
export function draftPoll(question: string, options: string[]): Omit<Poll, 'id'> | null {
  const q = question.trim();
  const opts = options.map((o) => o.trim()).filter(Boolean);
  const poll = { question: q, options: opts, counts: opts.map(() => 0), open: true };
  return parsePoll({ ...poll, id: 'draft' }) ? poll : null;
}

/** Tallies one vote per voter; a voter may change their mind while open. */
export function tally(votes: Map<string, number>, size: number, base?: number[]): number[] {
  const counts: number[] = Array.from({ length: size }, (_, i) => base?.[i] ?? 0);
  for (const option of votes.values()) counts[option] = (counts[option] ?? 0) + 1;
  return counts;
}

/** What I voted, per poll (local only). */
export const useMyVotes = create<{ votes: Record<string, number> }>()(() => ({ votes: {} }));

// The host's browser keeps who voted for what; only the counts are shared.
let votes = new Map<string, number>();
// Counts inherited from a previous host, whose voter list we never saw.
let base: number[] | undefined;

export const pollHost = {
  start(question: string, options: string[]) {
    const draft = draftPoll(question, options);
    if (!draft) return false;
    votes = new Map();
    base = undefined;
    pollChannel.set({ poll: { ...draft, id: crypto.randomUUID() } });
    return true;
  },
  vote(voter: string, id: string, option: number) {
    const poll = pollChannel.get().poll;
    if (!poll?.open || poll.id !== id || option < 0 || option >= poll.options.length) return;
    if (votes.get(voter) === option) return;
    votes.set(voter, option);
    pollChannel.set({ poll: { ...poll, counts: tally(votes, poll.options.length, base) } });
  },
  close() {
    const poll = pollChannel.get().poll;
    if (poll?.open) pollChannel.set({ poll: { ...poll, open: false } });
  },
  /** On becoming host: keep the running totals and count new votes on top. */
  adopt() {
    votes = new Map();
    base = pollChannel.get().poll?.counts;
  },
  remove() {
    votes = new Map();
    base = undefined;
    pollChannel.set({ poll: null });
  },
};
