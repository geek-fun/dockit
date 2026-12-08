import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentUiLocaleTag, getDocLanguage, lang } from '../../src/lang/index';

const mockLocalStorage = () => {
  const store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    clear: () => {
      Object.keys(store).forEach(key => delete store[key]);
    },
  };
};

describe('lang/index', () => {
  describe('getDocLanguage', () => {
    let originalLocalStorage: Storage;
    let originalNavigator: Navigator;

    beforeEach(() => {
      originalLocalStorage = global.localStorage;
      originalNavigator = global.navigator;
    });

    afterEach(() => {
      global.localStorage = originalLocalStorage;
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        writable: true,
        configurable: true,
      });
    });

    it('should return "en" when localStorage is undefined', () => {
      Object.defineProperty(global, 'localStorage', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it('should return "en" when lang is "auto" and navigator.language is not zh-CN', () => {
      const store = mockLocalStorage();
      store.setItem('lang', 'auto');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'en-US' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it('should return "cn" when lang is "auto" and navigator.language is zh-CN', () => {
      const store = mockLocalStorage();
      store.setItem('lang', 'auto');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'zh-CN' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('cn');
    });

    it('should return "en" when lang is "enUS"', () => {
      const store = mockLocalStorage();
      store.setItem('lang', 'enUS');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it('should return "cn" when lang is "zhCN"', () => {
      const store = mockLocalStorage();
      store.setItem('lang', 'zhCN');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('cn');
    });

    it('should return "en" when lang is not set', () => {
      const store = mockLocalStorage();
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'en-US' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it('should return "en" when navigator is undefined', () => {
      const store = mockLocalStorage();
      store.setItem('lang', 'auto');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it.each([
      ['zh-TW', 'cn'],
      ['zh-Hant-TW', 'cn'],
      ['zh-Hant', 'cn'],
      ['zh-HK', 'cn'],
      ['zh-MO', 'cn'],
      ['zh', 'cn'],
      ['zh-SG', 'cn'],
      ['en-US', 'en'],
    ])(
      'should resolve auto-detected navigator language %s to doc language "%s"',
      (language, expected) => {
        const store = mockLocalStorage();
        store.setItem('lang', 'auto');
        Object.defineProperty(global, 'localStorage', {
          value: store,
          writable: true,
          configurable: true,
        });
        Object.defineProperty(global, 'navigator', {
          value: { language },
          writable: true,
          configurable: true,
        });
        expect(getDocLanguage()).toBe(expected);
      },
    );

    it('should return "cn" when the persisted app store has languageType "zhTW"', () => {
      const store = mockLocalStorage();
      store.setItem('app', JSON.stringify({ languageType: 'zhTW' }));
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'en-US' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('cn');
    });

    it('should fall back to auto-detection when the persisted languageType is invalid', () => {
      const store = mockLocalStorage();
      store.setItem('app', JSON.stringify({ languageType: 'frFR' }));
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'en-US' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });

    it('should fall back to auto-detection when the persisted app state is corrupted', () => {
      const store = mockLocalStorage();
      store.setItem('app', '{not-json');
      Object.defineProperty(global, 'localStorage', {
        value: store,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(global, 'navigator', {
        value: { language: 'en-US' },
        writable: true,
        configurable: true,
      });
      expect(getDocLanguage()).toBe('en');
    });
  });

  describe('currentUiLocaleTag', () => {
    it.each([
      ['zhCN', 'zh-CN'],
      ['zhTW', 'zh-TW'],
      ['enUS', 'en-US'],
      ['ptBR', 'pt-BR'],
      ['jaJP', 'ja-JP'],
      ['koKR', 'ko-KR'],
      ['esES', 'es-ES'],
    ])('maps app locale %s to BCP-47 tag %s', (locale, expected) => {
      lang.global.locale.value = locale;
      expect(currentUiLocaleTag()).toBe(expected);
    });

    it('falls back to en-US for an unrecognized locale value', () => {
      lang.global.locale.value = 'frFR';
      expect(currentUiLocaleTag()).toBe('en-US');
      lang.global.locale.value = 'enUS';
    });
  });
});
