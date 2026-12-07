import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sfc = readFileSync(join(__dirname, '../../src/components/agent-message-bubble.vue'), 'utf8');
const themeCss = readFileSync(join(__dirname, '../../src/assets/styles/index.css'), 'utf8');

describe('agent-message-bubble layout contract', () => {
  it('does not apply pre-wrap whitespace to rendered thinking markdown', () => {
    const activityBodyBlock = sfc.match(/\.activity-body\s*\{([^}]*)\}/)?.[1] ?? '';
    const thinkingBodyBlock = sfc.match(/\.activity-body\.thinking-body\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(activityBodyBlock).not.toContain('white-space: pre-wrap');
    expect(activityBodyBlock).not.toContain('word-break: break-all');
    expect(thinkingBodyBlock).toContain('white-space: normal');
    expect(thinkingBodyBlock).toContain('word-break: normal');
  });

  it('keeps tool call details closed by default without an :open binding', () => {
    const toolCallsLoop =
      sfc.match(/<template v-for="tc in message\.toolCalls"[\s\S]*?<details([^>]*)>/)?.[1] ?? '';

    expect(toolCallsLoop).toContain('class="activity-item-details"');
    expect(toolCallsLoop).not.toContain('open');
  });

  it('styles user messages as a neutral glass container instead of solid primary', () => {
    const userContentBlock = sfc.match(/\.user-content\s*\{([^}]*)\}/)?.[1] ?? '';
    const lightBlock = themeCss.match(/:root\s*\{([^}]+)\}/)?.[1] ?? '';
    const darkBlock = themeCss.match(/\[theme='dark'\]\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(userContentBlock).not.toContain('var(--primary)');
    expect(userContentBlock).toContain('var(--chat-user-glass-bg)');
    expect(userContentBlock).toContain('var(--chat-user-glass-border)');
    expect(userContentBlock).toContain('var(--chat-user-glass-shadow)');
    expect(userContentBlock).toContain('color: hsl(var(--foreground))');
    expect(userContentBlock).toContain('backdrop-filter:');

    ['--chat-user-glass-bg', '--chat-user-glass-border', '--chat-user-glass-shadow'].forEach(
      token => {
        expect(lightBlock).toContain(token);
        expect(darkBlock).toContain(token);
      },
    );
  });

  it('renders assistant responses directly on the canvas without an outer bubble box', () => {
    const assistantBlock = sfc.match(/\.assistant-content\s*\{([^}]*)\}/)?.[1] ?? '';
    const errorBlock = sfc.match(/\.message-error \.assistant-content\s*\{([^}]*)\}/)?.[1] ?? '';
    const preCodeBlock = sfc.match(/\.markdown-body :deep\(pre > code\)\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(assistantBlock).toContain('background: transparent');
    expect(assistantBlock).not.toContain('var(--muted)');
    expect(errorBlock).toContain('border-radius:');
    expect(preCodeBlock).toContain('padding: 14px 16px');
    expect(sfc).not.toMatch(/\.markdown-body :deep\(pre code\)\s*\{[^}]*padding:\s*0/);
  });
});
