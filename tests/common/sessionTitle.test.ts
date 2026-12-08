import { describe, expect, it } from 'vitest';
import {
  deriveSessionTitle,
  isLegacyDefaultTitle,
  normalizeCustomTitle,
  resolveSessionDisplayTitle,
  shouldAutoDeriveTitle,
} from '@/common';

describe('sessionTitle', () => {
  describe('deriveSessionTitle', () => {
    it('trims, collapses newlines/whitespace, and strips markdown fence/prefix noise', () => {
      expect(deriveSessionTitle('  ##   Check cluster health\n\n  across all nodes  ')).toBe(
        'Check cluster health across all nodes',
      );
      expect(deriveSessionTitle('> - **Inspect shard allocation**')).toBe(
        'Inspect shard allocation',
      );
      expect(deriveSessionTitle('```json\n{"query": {"match_all": {}}}\n```')).toBe(
        '{"query": {"match_all": {}}}',
      );
    });

    it('truncates long Latin titles cleanly with ellipsis', () => {
      const longPrompt =
        'Explain why the Elasticsearch cluster yellow status persists after rebalancing shards';
      const derived = deriveSessionTitle(longPrompt, 50);
      expect(derived.endsWith('…')).toBe(true);
      expect(derived.length).toBeLessThanOrEqual(50);
      expect(derived).toBe('Explain why the Elasticsearch cluster yellow…');
    });

    it('truncates CJK and ZWJ emoji strings safely by grapheme cluster', () => {
      const cjk = '查询生产环境集群中所有未分配分片的索引并且给出详细的恢复建议和排查步骤说明';
      const derivedCjk = deriveSessionTitle(cjk, 20);
      expect(derivedCjk.endsWith('…')).toBe(true);
      expect([...derivedCjk].length).toBe(20);

      // Family ZWJ emoji is 1 grapheme composed of multiple code points
      const emojis = '👨‍👩‍👧‍👦'.repeat(10);
      const derivedEmoji = deriveSessionTitle(emojis, 5);
      expect(derivedEmoji).toBe(`${'👨‍👩‍👧‍👦'.repeat(4)}…`);
    });

    it('returns empty string for whitespace or empty fences', () => {
      expect(deriveSessionTitle('   \n\t  ')).toBe('');
      expect(deriveSessionTitle('```json\n```')).toBe('');
    });
  });

  describe('normalizeCustomTitle', () => {
    it('trims, collapses whitespace, rejects empty, and caps at 120 graphemes', () => {
      expect(normalizeCustomTitle('   ')).toBeNull();
      expect(normalizeCustomTitle('\n\t')).toBeNull();
      expect(normalizeCustomTitle('  Prod   Cluster\nDebug  ')).toBe('Prod Cluster Debug');
      expect(normalizeCustomTitle('x'.repeat(150))).toBe('x'.repeat(120));
    });
  });

  describe('legacy backfill & display resolution', () => {
    it('detects legacy default titles including source alias verbatim matches', () => {
      expect(isLegacyDefaultTitle('', [])).toBe(true);
      expect(isLegacyDefaultTitle('New Session', [])).toBe(true);
      expect(isLegacyDefaultTitle('New Chat', [])).toBe(true);
      expect(isLegacyDefaultTitle('prod_es, staging_mongo', ['prod_es', 'staging_mongo'])).toBe(
        true,
      );
      expect(isLegacyDefaultTitle('Slow query investigation', ['prod_es'])).toBe(false);
    });

    it('prioritizes custom titles, then first user message, then active source aliases, then fallback', () => {
      // Custom title wins even if it matches a legacy default or source alias
      expect(
        resolveSessionDisplayTitle(
          {
            title: 'New Session',
            title_customized: true,
            sources: [{ alias: 'prod_es' }],
            messages: [{ role: 'user', content: 'List indices' }],
          },
          '新对话',
        ),
      ).toBe('New Session');

      // Non-customized legacy English 'New Session' falls back to first user message (fixes non-EN bug!)
      expect(
        resolveSessionDisplayTitle(
          {
            title: 'New Session',
            title_customized: false,
            sources: [{ alias: 'prod_es' }],
            messages: [
              { role: 'system', content: 'sys' },
              { role: 'user', content: 'Show top 5 slow queries' },
            ],
          },
          '新对话',
        ),
      ).toBe('Show top 5 slow queries');

      // Legacy source-alias title with a user message prefers first user message over source alias
      expect(
        resolveSessionDisplayTitle(
          {
            title: 'prod_es',
            title_customized: false,
            sources: [{ alias: 'prod_es' }],
            messages: [{ role: 'user', content: 'Check index mappings' }],
          },
          'New Chat',
        ),
      ).toBe('Check index mappings');

      // No user messages yet → falls back to active source aliases
      expect(
        resolveSessionDisplayTitle(
          {
            title: '',
            title_customized: false,
            sources: [{ alias: 'prod_es' }, { alias: 'old_es', detached: true }],
            messages: [],
          },
          'New Chat',
        ),
      ).toBe('prod_es');

      // Completely empty session → localized fallback label
      expect(
        resolveSessionDisplayTitle(
          {
            title: '',
            title_customized: false,
            sources: [],
            messages: [],
          },
          '新对话',
        ),
      ).toBe('新对话');
    });

    it('determines shouldAutoDeriveTitle accurately', () => {
      expect(
        shouldAutoDeriveTitle({
          title: '',
          title_customized: false,
          sources: [],
          messages: [],
        }),
      ).toBe(true);

      expect(
        shouldAutoDeriveTitle({
          title: 'prod_es',
          title_customized: false,
          sources: [{ alias: 'prod_es' }],
          messages: [],
        }),
      ).toBe(true);

      expect(
        shouldAutoDeriveTitle({
          title: 'Cluster health check',
          title_customized: false,
          sources: [{ alias: 'prod_es' }],
          messages: [],
        }),
      ).toBe(false);

      expect(
        shouldAutoDeriveTitle({
          title: 'New Session',
          title_customized: true,
          sources: [],
          messages: [],
        }),
      ).toBe(false);
    });
  });
});
