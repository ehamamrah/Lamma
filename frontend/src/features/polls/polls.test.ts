import { draftPoll, parsePoll, parseVote, pollChannel, pollHost, tally } from './polls';

beforeEach(() => pollHost.remove());

const valid = { id: 'p1', question: 'Lunch?', options: ['Yes', 'No'], counts: [0, 0], open: true };

test('polls are validated', () => {
  expect(parsePoll(valid)).toEqual(valid);
  expect(parsePoll({ ...valid, options: ['Only one'], counts: [0] })).toBeNull();
  expect(parsePoll({ ...valid, counts: [0] })).toBeNull();
  expect(parsePoll({ ...valid, counts: [-1, 0] })).toBeNull();
  expect(parsePoll({ ...valid, question: 'x'.repeat(201) })).toBeNull();
  expect(parsePoll({ ...valid, options: ['a', '   '] })).toBeNull();
});

test('drafts drop empty answers', () => {
  expect(draftPoll(' Lunch? ', ['Yes', '', 'No'])?.options).toEqual(['Yes', 'No']);
  expect(draftPoll('Lunch?', ['Yes', ''])).toBeNull();
});

test('one vote per voter, which they may change while the poll is open', () => {
  expect(pollHost.start('Lunch?', ['Yes', 'No'])).toBe(true);
  const id = pollChannel.get().poll!.id;
  pollHost.vote('a', id, 0);
  pollHost.vote('a', id, 0);
  pollHost.vote('b', id, 0);
  pollHost.vote('a', id, 1);
  pollHost.vote('c', 'other-poll', 0);
  pollHost.vote('c', id, 5);
  expect(pollChannel.get().poll!.counts).toEqual([1, 1]);
  pollHost.close();
  pollHost.vote('d', id, 0);
  expect(pollChannel.get().poll).toMatchObject({ counts: [1, 1], open: false });
});

test('votes and tallies', () => {
  expect(parseVote({ t: 'vote', id: 'p', option: 1 })).toEqual({ id: 'p', option: 1 });
  expect(parseVote({ t: 'vote', id: 'p', option: 1.5 })).toBeNull();
  expect(
    tally(
      new Map([
        ['a', 1],
        ['b', 1],
      ]),
      3,
    ),
  ).toEqual([0, 2, 0]);
});

test('a new host keeps the totals it inherited', () => {
  pollHost.start('Lunch?', ['Yes', 'No']);
  const poll = pollChannel.get().poll!;
  pollChannel.set({ poll: { ...poll, counts: [3, 1] } }); // as mirrored from the old host
  pollHost.adopt();
  pollHost.vote('z', poll.id, 1);
  expect(pollChannel.get().poll!.counts).toEqual([3, 2]);
});
