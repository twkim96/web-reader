import { useCallback, useState } from 'react';
import { clampReaderMarginStep } from '../lib/readerSpacing.ts';
import type { ShelfDockStyle, ViewerSettings } from '../types.ts';
import {
  normalizeReaderDictionaryProvider,
  normalizeReaderLanguage,
  normalizeReaderTranslationProvider,
  normalizeReaderTranslationSourceLanguage,
} from '../lib/readerLanguageTools.ts';
import {
  normalizeReaderTtsChapterEndAction,
  normalizeReaderTtsLanguage,
  normalizeReaderTtsRate,
  normalizeReaderTtsVoiceUri,
} from '../lib/readerTts.ts';

const SETTINGS_KEY = 'viewer_settings';
const TTS_CONTINUOUS_DEFAULTS_KEY = 'viewer_settings_tts_continuous_defaults_v1';

const normalizeShelfDockStyle = (value: unknown): ShelfDockStyle => (
  value === 'glass' || value === 'modern' || value === 'standard'
    ? value
    : 'glass'
);

export const defaultSettings: ViewerSettings = {
  fontSize: 20,
  lineHeight: 1.9,
  paragraphSpacing: 1,
  firstLineIndent: 'book',
  koreanWordWrap: 'book',
  padding: 24,
  horizontalMarginStep: 4,
  verticalMarginStep: 4,
  textAlign: 'justify',
  theme: 'midnight',
  navMode: 'scroll',
  archiveWebtoonMode: false,
  tapTopBottomPercent: 33,
  tapLeftRightPercent: 30,
  landscapeTwoPage: false,
  autoOpenLastBook: true,
  summarizeBookTitles: true,
  showRecommendedBooks: true,
  fontFamily: 'ridi',
  accentColor: 'rose',
  translationProvider: 'auto',
  translationSourceLanguage: 'auto',
  translationTargetLanguage: 'ko',
  dictionaryProvider: 'naver',
  ttsLanguage: 'auto',
  ttsVoiceURI: '',
  ttsRate: 1,
  ttsChapterEndAction: 'next',
  shelfDockStyle: 'glass',
  customThemes: [],
};

export const getStoredViewerSettings = () => {
  if (typeof window === 'undefined') return defaultSettings;

  const savedSettings = localStorage.getItem(SETTINGS_KEY);
  if (!savedSettings) {
    localStorage.setItem(TTS_CONTINUOUS_DEFAULTS_KEY, '1');
    return defaultSettings;
  }

  try {
    const parsed: unknown = JSON.parse(savedSettings);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultSettings;
    const shouldAdoptContinuousDefaults = localStorage.getItem(TTS_CONTINUOUS_DEFAULTS_KEY) !== '1';
    const merged = {
      ...defaultSettings,
      ...parsed,
      ...(shouldAdoptContinuousDefaults ? { ttsChapterEndAction: 'next' as const } : {}),
    } as ViewerSettings;
    if (shouldAdoptContinuousDefaults) {
      localStorage.setItem(TTS_CONTINUOUS_DEFAULTS_KEY, '1');
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    }
    return {
      ...merged,
      firstLineIndent: merged.firstLineIndent === 'none' || merged.firstLineIndent === 'one-em' ? merged.firstLineIndent : 'book' as const,
      koreanWordWrap: merged.koreanWordWrap === 'syllable' || merged.koreanWordWrap === 'word' ? merged.koreanWordWrap : 'book' as const,
      horizontalMarginStep: clampReaderMarginStep(merged.horizontalMarginStep),
      verticalMarginStep: clampReaderMarginStep(merged.verticalMarginStep),
      landscapeTwoPage: merged.landscapeTwoPage === true,
      summarizeBookTitles: merged.summarizeBookTitles !== false,
      showRecommendedBooks: merged.showRecommendedBooks !== false,
      archiveWebtoonMode: merged.archiveWebtoonMode === true,
      translationProvider: normalizeReaderTranslationProvider(merged.translationProvider),
      translationSourceLanguage: normalizeReaderTranslationSourceLanguage(
        merged.translationSourceLanguage,
      ),
      translationTargetLanguage: normalizeReaderLanguage(
        merged.translationTargetLanguage,
        'ko',
      ),
      dictionaryProvider: normalizeReaderDictionaryProvider(merged.dictionaryProvider),
      ttsLanguage: normalizeReaderTtsLanguage(merged.ttsLanguage),
      ttsVoiceURI: normalizeReaderTtsVoiceUri(merged.ttsVoiceURI),
      ttsRate: normalizeReaderTtsRate(merged.ttsRate),
      ttsChapterEndAction: normalizeReaderTtsChapterEndAction(merged.ttsChapterEndAction),
      shelfDockStyle: normalizeShelfDockStyle(merged.shelfDockStyle),
    };
  } catch {
    return defaultSettings;
  }
};

export const useViewerSettings = () => {
  const [settings, setSettings] = useState<ViewerSettings>(getStoredViewerSettings);

  const updateSettings = useCallback((newSettings: Partial<ViewerSettings>) => {
    setSettings(prev => {
      const updated = { ...prev, ...newSettings };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  return {
    settings,
    updateSettings,
  };
};
