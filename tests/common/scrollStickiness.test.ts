import { describe, expect, it } from 'vitest';
import {
  isNearBottom,
  decideStickOnScroll,
  shouldScrollOnAppend,
  computeStreamingSignature,
  isStatusDoneTransition,
  STICKY_THRESHOLD_PX,
  SCROLL_UP_THRESHOLD_PX,
  type ScrollableMessage,
} from '../../src/common/scrollStickiness';

describe('isNearBottom', () => {
  it('returns true when exactly at the bottom (distance 0)', () => {
    expect(isNearBottom(1000, 600, 400)).toBe(true);
  });

  it('returns false when scrolled up far from the bottom', () => {
    expect(isNearBottom(1000, 100, 400)).toBe(false);
  });

  it('returns true when within the sticky threshold (distance 32)', () => {
    expect(isNearBottom(1000, 568, 400)).toBe(true);
  });

  it('returns false just past the sticky threshold (distance 33)', () => {
    expect(isNearBottom(1000, 567, 400)).toBe(false);
  });

  it('honors a custom threshold', () => {
    expect(isNearBottom(1000, 550, 400, 100)).toBe(true);
    expect(isNearBottom(1000, 490, 400, 100)).toBe(false);
  });

  it('exposes the sticky threshold constant', () => {
    expect(STICKY_THRESHOLD_PX).toBe(32);
  });
});

describe('decideStickOnScroll', () => {
  const at = (top: number, height = 1000, viewportHeight = 400) => ({
    top,
    height,
    viewportHeight,
  });

  it("returns 'stick' when near the bottom (scroll back resumes auto-scroll)", () => {
    expect(decideStickOnScroll(at(568), at(100))).toBe('stick');
  });

  it("returns 'release' on genuine upward scroll while not near the bottom", () => {
    expect(decideStickOnScroll(at(100), at(500))).toBe('release');
  });

  it("returns 'keep' when stationary and not near the bottom (virtua churn)", () => {
    expect(decideStickOnScroll(at(500), at(500))).toBe('keep');
  });

  it("returns 'keep' on downward scroll while not near the bottom (virtua correction)", () => {
    expect(decideStickOnScroll(at(510), at(500))).toBe('keep');
  });

  it('keeps following when virtua remeasures items and moves upward out of the threshold', () => {
    expect(decideStickOnScroll(at(3833, 4463, 592), at(3924, 4516, 592))).toBe('keep');
  });

  it('preserves the follow state when resizing brings the bottom into view', () => {
    expect(decideStickOnScroll(at(500, 1000, 510), at(500))).toBe('keep');
  });

  it("returns 'keep' on micro-upward scroll within the threshold (virtua jitter)", () => {
    expect(decideStickOnScroll(at(498), at(500))).toBe('keep');
  });

  it("gives 'stick' priority over upward movement when near the bottom", () => {
    expect(decideStickOnScroll(at(568), at(600))).toBe('stick');
  });

  it('honors a custom scroll-up threshold', () => {
    expect(decideStickOnScroll(at(490), at(500), 5)).toBe('release');
    expect(decideStickOnScroll(at(490), at(500), 20)).toBe('keep');
  });

  it('exposes the scroll-up threshold constant', () => {
    expect(SCROLL_UP_THRESHOLD_PX).toBe(2);
  });
});

describe('shouldScrollOnAppend', () => {
  it('follows appended messages when pinned to the bottom', () => {
    expect(shouldScrollOnAppend(true, 5, 4)).toBe(true);
  });

  it('follows the first message when pinned to the bottom', () => {
    expect(shouldScrollOnAppend(true, 1, 0)).toBe(true);
  });

  it('preserves the reading position when a background message is appended', () => {
    expect(shouldScrollOnAppend(false, 5, 4)).toBe(false);
  });

  it('returns false when a message is removed (compaction/trim)', () => {
    expect(shouldScrollOnAppend(true, 3, 4)).toBe(false);
  });

  it('returns false when length is unchanged', () => {
    expect(shouldScrollOnAppend(true, 4, 4)).toBe(false);
  });
});

describe('computeStreamingSignature', () => {
  const msg = (partial: Partial<ScrollableMessage>): ScrollableMessage => ({
    content: '',
    thinking: '',
    status: 'streaming',
    toolCalls: [],
    ...partial,
  });

  it('changes when content length grows (streaming)', () => {
    const before = computeStreamingSignature(msg({ content: 'a'.repeat(10) }));
    const after = computeStreamingSignature(msg({ content: 'a'.repeat(20) }));
    expect(after).not.toBe(before);
  });

  it('changes when thinking length grows', () => {
    const before = computeStreamingSignature(msg({ thinking: 'a'.repeat(5) }));
    const after = computeStreamingSignature(msg({ thinking: 'a'.repeat(15) }));
    expect(after).not.toBe(before);
  });

  it('changes when a tool result is set (toolCall.result grows)', () => {
    const before = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'executing', requiresConfirmation: false }] }),
    );
    const after = computeStreamingSignature(
      msg({
        toolCalls: [{ status: 'executing', result: 'x'.repeat(100), requiresConfirmation: false }],
      }),
    );
    expect(after).not.toBe(before);
  });

  it('changes when a tool call status transitions', () => {
    const before = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'executing', requiresConfirmation: false }] }),
    );
    const after = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'done', requiresConfirmation: false }] }),
    );
    expect(after).not.toBe(before);
  });

  it('changes when a tool call requires confirmation (confirmation card)', () => {
    const before = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'pending', requiresConfirmation: false }] }),
    );
    const after = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'pending', requiresConfirmation: true }] }),
    );
    expect(after).not.toBe(before);
  });

  it('changes when status transitions to done (answer available)', () => {
    const before = computeStreamingSignature(msg({ status: 'streaming' }));
    const after = computeStreamingSignature(msg({ status: 'done' }));
    expect(after).not.toBe(before);
  });

  it('includes every tool call in the signature', () => {
    const one = computeStreamingSignature(
      msg({ toolCalls: [{ status: 'done', requiresConfirmation: false }] }),
    );
    const two = computeStreamingSignature(
      msg({
        toolCalls: [
          { status: 'done', requiresConfirmation: false },
          { status: 'executing', requiresConfirmation: false },
        ],
      }),
    );
    expect(two).not.toBe(one);
  });

  it('returns empty string for undefined message', () => {
    expect(computeStreamingSignature(undefined)).toBe('');
  });

  it('handles a message without tool calls', () => {
    expect(computeStreamingSignature(msg({ content: 'hi', status: 'done' }))).toBe('2:0:done:');
  });

  it('handles an empty message', () => {
    expect(computeStreamingSignature(msg({}))).toBe('0:0:streaming:');
  });
});

describe('isStatusDoneTransition', () => {
  it('detects streaming → done', () => {
    expect(isStatusDoneTransition('streaming', 'done')).toBe(true);
  });

  it('detects pending → done', () => {
    expect(isStatusDoneTransition('pending', 'done')).toBe(true);
  });

  it('detects undefined → done (initial load of a done message)', () => {
    expect(isStatusDoneTransition(undefined, 'done')).toBe(true);
  });

  it('returns false when already done', () => {
    expect(isStatusDoneTransition('done', 'done')).toBe(false);
  });

  it('returns false when transitioning to error', () => {
    expect(isStatusDoneTransition('streaming', 'error')).toBe(false);
  });

  it('returns false when staying streaming', () => {
    expect(isStatusDoneTransition('streaming', 'streaming')).toBe(false);
  });

  it('returns false when entering streaming from undefined', () => {
    expect(isStatusDoneTransition(undefined, 'streaming')).toBe(false);
  });
});
