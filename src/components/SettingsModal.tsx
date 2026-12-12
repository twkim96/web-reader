// src/components/SettingsModal.tsx
import React, { useState } from 'react';
import { ChevronDown, Languages, RotateCcw, Minus, Plus } from 'lucide-react';
import type {
  AnnotationPaletteItem,
  HighlightColorId,
  ThemeClasses,
  ViewerSettings,
} from '../types';
import {
  clampTapZonePercent,
  DEFAULT_LEFT_RIGHT_TAP_PERCENT,
  DEFAULT_TOP_BOTTOM_TAP_PERCENT,
  getEffectiveNavigationMode,
  getNavigationOptions,
} from '../lib/readerNavigation';
import { clampReaderMarginStep } from '../lib/readerSpacing';
import { ReaderModalFrame } from './reader/ReaderModalFrame';
import { MenuSheetHeader } from './MenuSheetHeader';
import { useMouseDragScroll } from '../hooks/useMouseDragScroll';
import { getHighlightColor } from '../lib/annotationPolicy';
import {
  ANNOTATION_PALETTE_LABEL_MAX_LENGTH,
  ANNOTATION_PALETTE_MEANING_MAX_LENGTH,
} from '../lib/annotationPalette';
import {
  READER_DICTIONARY_PROVIDERS,
  READER_LANGUAGE_OPTIONS,
  READER_TRANSLATION_PROVIDERS,
} from '../lib/readerLanguageTools';
import { isBrowserTranslatorExposed } from '../lib/browserTranslator';
import { defaultSettings } from '../hooks/useViewerSettings';

const fonts = [
  ['ridi', '리디 바탕'], ['chosunIlboMyungjo', '조선 명조'],
  ['chosunGu', '조선 굴림'], ['gowunBatang', '고운바탕'], ['gowunDodum', '고운돋움'],
] as const;

interface SettingsModalProps {
  settings: ViewerSettings;
  onUpdateSettings: (s: Partial<ViewerSettings>) => void;
  onClose: () => void;
  theme: ThemeClasses;
  isFixedLayout?: boolean;
  annotationPalette: AnnotationPaletteItem[];
  onUpdatePaletteItem: (
    colorId: HighlightColorId,
    patch: Partial<Pick<AnnotationPaletteItem, 'label' | 'meaning'>>,
  ) => void;
  onResetPalette: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ 
  settings,
  onUpdateSettings,
  onClose,
  theme,
  isFixedLayout = false,
  annotationPalette,
  onUpdatePaletteItem,
  onResetPalette,
}) => {
  const [screenOptions, setScreenOptions] = useState(false);
  const [showFonts, setShowFonts] = useState(false);
  const behavior = isFixedLayout || screenOptions;
  const [showAdvancedSizing, setShowAdvancedSizing] = useState(false);
  const [showAnnotationPalette, setShowAnnotationPalette] = useState(false);
  const [showLanguageTools, setShowLanguageTools] = useState(false);
  const labelStyle = "text-xs font-semibold block text-left mb-1 app-menu-secondary";
  const optionBtnStyle = `app-menu-sheet-action app-menu-sheet-choice h-9 px-3 rounded-lg text-xs font-bold transition-all active:scale-95`;
  const stepperBtnStyle = 'grid size-10 place-items-center rounded-full hover:bg-current/5 active:scale-95 disabled:opacity-30';
  const resetTypography = () => {
    const { fontSize, lineHeight, fontFamily, paragraphSpacing, horizontalMarginStep, verticalMarginStep, firstLineIndent, koreanWordWrap } = defaultSettings;
    onUpdateSettings({ fontSize, lineHeight, fontFamily, paragraphSpacing, horizontalMarginStep, verticalMarginStep, firstLineIndent, koreanWordWrap });
  };
  const toggleAdvancedSizing = () => setShowAdvancedSizing((current) => !current);
  const fontDragHandlers = useMouseDragScroll();
  const paragraphSpacing = settings.paragraphSpacing ?? 1;
  const horizontalMarginStep = clampReaderMarginStep(settings.horizontalMarginStep);
  const verticalMarginStep = clampReaderMarginStep(settings.verticalMarginStep);
  const topBottomTapPercent = clampTapZonePercent(
    settings.tapTopBottomPercent,
    DEFAULT_TOP_BOTTOM_TAP_PERCENT,
  );
  const leftRightTapPercent = clampTapZonePercent(
    settings.tapLeftRightPercent,
    DEFAULT_LEFT_RIGHT_TAP_PERCENT,
  );

  const navOptions = getNavigationOptions(isFixedLayout);
  const selectedNavMode = getEffectiveNavigationMode(settings.navMode, isFixedLayout);
  const browserTranslatorAvailable = isBrowserTranslatorExposed();
  const renderStepperRow = ({
    label,
    value,
    decreaseLabel,
    increaseLabel,
    onDecrease,
    onIncrease,
    decreaseDisabled,
    increaseDisabled,
  }: {
    label: string;
    value: React.ReactNode;
    decreaseLabel: string;
    increaseLabel: string;
    onDecrease: () => void;
    onIncrease: () => void;
    decreaseDisabled?: boolean;
    increaseDisabled?: boolean;
  }) => (
    <div className="flex min-h-14 items-center justify-between gap-2 border-t border-current/10 text-sm">
      <span className="font-medium">{label}</span>
      <div className="flex shrink-0 items-center gap-1">
        <button aria-label={decreaseLabel} onClick={onDecrease} disabled={decreaseDisabled} className={stepperBtnStyle}><Minus size={17} /></button>
        <span className="w-10 text-center font-bold tabular-nums">{value}</span>
        <button aria-label={increaseLabel} onClick={onIncrease} disabled={increaseDisabled} className={stepperBtnStyle}><Plus size={17} /></button>
      </div>
    </div>
  );

  const textChoice = <K extends 'firstLineIndent' | 'koreanWordWrap',>(
    label: string, key: K, options: ReadonlyArray<readonly [NonNullable<ViewerSettings[K]>, string]>,
  ) => (
    <div role="group" aria-label={label}>
      <span className={labelStyle}>{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([value, name]) => {
          const selected = (settings[key] ?? 'book') === value;
          return <button type="button" key={value} aria-pressed={selected}
            onClick={() => onUpdateSettings({ [key]: value })}
            className={`${optionBtnStyle} ${selected ? 'bg-accent-600 text-white' : ''}`}>{name}</button>;
        })}
      </div>
    </div>
  );

  const tapAreaControls = (
    <>
      {renderStepperRow({
        label: '상/하 탭 영역',
        value: `${topBottomTapPercent}%`,
        decreaseLabel: '상/하 탭 영역 줄이기',
        increaseLabel: '상/하 탭 영역 늘리기',
        onDecrease: () => onUpdateSettings({
          tapTopBottomPercent: clampTapZonePercent(
            topBottomTapPercent - 1,
            DEFAULT_TOP_BOTTOM_TAP_PERCENT,
          ),
        }),
        onIncrease: () => onUpdateSettings({
          tapTopBottomPercent: clampTapZonePercent(
            topBottomTapPercent + 1,
            DEFAULT_TOP_BOTTOM_TAP_PERCENT,
          ),
        }),
      })}

      {renderStepperRow({
        label: '좌/우 탭 영역',
        value: `${leftRightTapPercent}%`,
        decreaseLabel: '좌/우 탭 영역 줄이기',
        increaseLabel: '좌/우 탭 영역 늘리기',
        onDecrease: () => onUpdateSettings({
          tapLeftRightPercent: clampTapZonePercent(
            leftRightTapPercent - 1,
            DEFAULT_LEFT_RIGHT_TAP_PERCENT,
          ),
        }),
        onIncrease: () => onUpdateSettings({
          tapLeftRightPercent: clampTapZonePercent(
            leftRightTapPercent + 1,
            DEFAULT_LEFT_RIGHT_TAP_PERCENT,
          ),
        }),
      })}
    </>
  );
  const renderSizeDisclosureToggle = () => (
    <button
      type="button"
      aria-expanded={showAdvancedSizing}
      aria-label={showAdvancedSizing ? '글자 크기 상세 접기' : '글자 크기 상세 펼치기'}
      onClick={toggleAdvancedSizing}
      className="app-size-disclosure flex w-full items-center gap-2 py-1 transition-opacity active:opacity-70"
    >
      <span className="h-px flex-1 bg-current/15" />
      <ChevronDown size={14} className={`shrink-0 transition-transform ${showAdvancedSizing ? 'rotate-180' : 'rotate-0'}`} />
      <span className="h-px flex-1 bg-current/15" />
    </button>
  );

  return (
    <ReaderModalFrame
      ariaLabel="리더 설정"
      menuSheet
      noBlur
      placement="center"
      theme={theme}
      onClose={onClose}
      size="content"
      className="font-sans sm:h-[36rem] max-h-[85dvh] p-0 flex flex-col"
    >
      <MenuSheetHeader kind="settings" title="읽기 설정" closeLabel="리더 설정 닫기" onClose={onClose}
        borderClass={theme.border} secondaryClass={theme.secondary} />
      {!isFixedLayout && (
        <div role="group" aria-label="읽기 설정 분류" className="flex shrink-0 gap-2 px-5 pb-2 sm:px-6">
          {['글자와 간격', '화면과 동작'].map((label, index) => (
            <button type="button" key={label} data-settings-panel={index ? "behavior" : "text"} aria-pressed={behavior === (index === 1)}
              onClick={() => setScreenOptions(index === 1)}
              className={`min-h-9 rounded-xl border px-3 text-xs font-semibold ${behavior === (index === 1)
                ? 'border-accent-500/40 bg-accent-500/10 text-accent-500' : 'border-current/10 bg-current/5'}`}>{label}</button>
          ))}
        </div>
      )}
      <div key={String(behavior)} data-reader-settings-content="true" className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-4 sm:px-6">
        {!isFixedLayout && <div hidden={behavior}>
          <button type="button" aria-expanded={showFonts} onClick={() => setShowFonts(value => !value)}
            className="flex min-h-12 w-full items-center justify-between gap-2 text-sm">
            <span>글꼴</span>
            <span className="flex items-center gap-1 font-semibold">{fonts.find(([key]) => key === settings.fontFamily)?.[1] ?? '리디 바탕'}
              <ChevronDown size={15} className={showFonts ? 'rotate-180' : ''} />
            </span>
          </button>
          <div hidden={!showFonts}>
            <div {...fontDragHandlers} data-reader-font-options="true" className="app-font-options flex flex-nowrap items-center justify-start gap-2 overflow-x-auto overscroll-x-contain py-1.5">
              {fonts.map(([f, label]) => (
                <button
                  key={f}
                  aria-pressed={settings.fontFamily === f}
                  onClick={() => onUpdateSettings({ fontFamily: f })}
                  className={`${optionBtnStyle} shrink-0 whitespace-nowrap ${settings.fontFamily === f ? 'bg-accent-600 text-white' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {renderStepperRow({
            label: '글자 크기', value: settings.fontSize,
            decreaseLabel: '글자 크기 줄이기', increaseLabel: '글자 크기 늘리기',
            decreaseDisabled: settings.fontSize <= 12, increaseDisabled: settings.fontSize >= 40,
            onDecrease: () => onUpdateSettings({ fontSize: Math.max(12, settings.fontSize - 1) }),
            onIncrease: () => onUpdateSettings({ fontSize: Math.min(40, settings.fontSize + 1) }),
          })}
          {renderStepperRow({
            label: '줄간격',
            value: settings.lineHeight.toFixed(1),
            decreaseLabel: '줄간격 줄이기',
            increaseLabel: '줄간격 늘리기',
            onDecrease: () => onUpdateSettings({
              lineHeight: Math.max(1.0, parseFloat((settings.lineHeight - 0.1).toFixed(1))),
            }),
            onIncrease: () => onUpdateSettings({
              lineHeight: Math.min(3.0, parseFloat((settings.lineHeight + 0.1).toFixed(1))),
            }),
          })}
          {renderStepperRow({
            label: '좌/우 여백',
            value: `${horizontalMarginStep}/7`,
            decreaseLabel: '좌/우 여백 줄이기',
            increaseLabel: '좌/우 여백 늘리기',
            decreaseDisabled: horizontalMarginStep <= 1,
            increaseDisabled: horizontalMarginStep >= 7,
            onDecrease: () => onUpdateSettings({ horizontalMarginStep: clampReaderMarginStep(horizontalMarginStep - 1) }),
            onIncrease: () => onUpdateSettings({ horizontalMarginStep: clampReaderMarginStep(horizontalMarginStep + 1) }),
          })}
          {renderSizeDisclosureToggle()}
          {showAdvancedSizing && <div className="space-y-3">
            {renderStepperRow({
              label: '단락 간격',
              value: paragraphSpacing.toFixed(1),
              decreaseLabel: '단락 간격 줄이기',
              increaseLabel: '단락 간격 늘리기',
              onDecrease: () => onUpdateSettings({
                paragraphSpacing: Math.max(0, parseFloat((paragraphSpacing - 0.1).toFixed(1))),
              }),
              onIncrease: () => onUpdateSettings({
                paragraphSpacing: Math.min(3, parseFloat((paragraphSpacing + 0.1).toFixed(1))),
              }),
            })}
            {renderStepperRow({
              label: '상/하 여백',
              value: `${verticalMarginStep}/7`,
              decreaseLabel: '상/하 여백 줄이기',
              increaseLabel: '상/하 여백 늘리기',
              decreaseDisabled: verticalMarginStep <= 1,
              increaseDisabled: verticalMarginStep >= 7,
              onDecrease: () => onUpdateSettings({ verticalMarginStep: clampReaderMarginStep(verticalMarginStep - 1) }),
              onIncrease: () => onUpdateSettings({ verticalMarginStep: clampReaderMarginStep(verticalMarginStep + 1) }),
            })}

            {textChoice('첫 줄 들여쓰기', 'firstLineIndent', [['book', '책 기본'], ['none', '없음'], ['one-em', '한 글자']])}
            {textChoice('한글 줄바꿈', 'koreanWordWrap', [['book', '책 기본'], ['syllable', '글자 단위'], ['word', '단어 유지']])}
          </div>}
          <button type="button" onClick={resetTypography} className="mt-2 flex min-h-10 items-center gap-2 text-xs font-medium opacity-70 hover:opacity-100">
            <RotateCcw size={14} />기본값으로 복원
          </button>
        </div>}
        <div hidden={!behavior} className="space-y-4 pt-5">
          <div data-reader-settings-navigation="true">
            <label className={labelStyle}>열람방식</label>
            <div className="flex flex-wrap items-center justify-start gap-2 pt-1.5">
              {navOptions.map(opt => (
                <button
                  key={opt.value}
                  aria-pressed={selectedNavMode === opt.value}
                  onClick={() => onUpdateSettings({ navMode: opt.value })}
                  className={`${optionBtnStyle} uppercase ${selectedNavMode === opt.value ? 'bg-accent-600 text-white' : ''}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>{tapAreaControls}</div>
          <div data-reader-settings-toggle-group="true" className="space-y-3">
            <label
              data-reader-settings-summarize-titles="true"
              className="flex items-center justify-between gap-4 rounded-xl py-1 text-left"
            >
              <span className="text-sm font-medium leading-snug">제목 요약으로 보기</span>
              <input
                type="checkbox"
                checked={settings.summarizeBookTitles !== false}
                onChange={(event) => onUpdateSettings({ summarizeBookTitles: event.target.checked })}
                className="h-4 w-4 shrink-0 accent-accent-600"
              />
            </label>
            {!isFixedLayout && (
              <label
                data-reader-settings-landscape-two-page="true"
                className="flex items-center justify-between gap-4 rounded-xl py-1 text-left"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium leading-snug">
                    자동 2페이지 보기
                  </span>
                </span>
                <input
                  type="checkbox"
                  aria-label="자동 2페이지 보기"
                  checked={settings.landscapeTwoPage === true}
                  onChange={(event) => onUpdateSettings({
                    landscapeTwoPage: event.target.checked,
                  })}
                  className="h-4 w-4 shrink-0 accent-accent-600"
                />
              </label>
            )}

            <label
              data-reader-settings-auto-open="true"
              className="flex items-center justify-between gap-4 rounded-xl py-1 text-left"
            >
              <span className="text-sm font-medium leading-snug">
                마지막으로 읽던 책 자동 열기
              </span>
              <input
                type="checkbox"
                checked={settings.autoOpenLastBook}
                onChange={(event) => onUpdateSettings({ autoOpenLastBook: event.target.checked })}
                className="h-4 w-4 shrink-0 accent-accent-600"
              />
            </label>
          </div>

          {!isFixedLayout && (
            <div className={`overflow-hidden border-t ${theme.border}`}>
              <button
                type="button"
                aria-expanded={showLanguageTools}
                onClick={() => setShowLanguageTools((current) => !current)}
                className="flex min-h-12 w-full items-center gap-3 px-3 text-left hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Languages size={17} className="shrink-0 opacity-55" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-black">번역·사전 설정</span>
                  <span className="block text-xs font-bold app-menu-secondary">
                    내장 번역과 외부 검색 경로를 정합니다
                  </span>
                </span>
                <ChevronDown size={16} className={`transition-transform ${showLanguageTools ? 'rotate-180' : ''}`} />
              </button>

              {showLanguageTools && (
                <div className={`space-y-3 border-t ${theme.border} p-3`}>
                  <label className="block">
                    <span className={labelStyle}>Translation path</span>
                    <select
                      aria-label="기본 번역 경로"
                      value={settings.translationProvider}
                      onChange={(event) => onUpdateSettings({
                        translationProvider: event.target.value as ViewerSettings['translationProvider'],
                      })}
                      className={`app-menu-sheet-action min-h-10 w-full rounded-xl border ${theme.border} px-3 text-xs font-bold outline-none`}
                    >
                      {READER_TRANSLATION_PROVIDERS.map((provider) => (
                        <option
                          key={provider.value}
                          value={provider.value}
                          disabled={provider.value === 'browser' && !browserTranslatorAvailable}
                        >
                          {provider.label}
                          {provider.value === 'auto' ? ' (내장 우선, Google fallback)' : ''}
                          {provider.value === 'browser' && !browserTranslatorAvailable ? ' (현재 미지원)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block min-w-0">
                      <span className={labelStyle}>Source</span>
                      <select
                        aria-label="번역 원문 언어"
                        value={settings.translationSourceLanguage}
                        onChange={(event) => onUpdateSettings({
                          translationSourceLanguage: event.target.value as ViewerSettings['translationSourceLanguage'],
                        })}
                        className={`app-menu-sheet-action min-h-10 w-full rounded-xl border ${theme.border} px-2 text-xs font-bold outline-none`}
                      >
                        <option value="auto">자동 추정</option>
                        {READER_LANGUAGE_OPTIONS.map((language) => (
                          <option key={language.value} value={language.value}>{language.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="block min-w-0">
                      <span className={labelStyle}>Target</span>
                      <select
                        aria-label="번역 대상 언어"
                        value={settings.translationTargetLanguage}
                        onChange={(event) => onUpdateSettings({
                          translationTargetLanguage: event.target.value as ViewerSettings['translationTargetLanguage'],
                        })}
                        className={`app-menu-sheet-action min-h-10 w-full rounded-xl border ${theme.border} px-2 text-xs font-bold outline-none`}
                      >
                        {READER_LANGUAGE_OPTIONS.map((language) => (
                          <option key={language.value} value={language.value}>{language.label}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block">
                    <span className={labelStyle}>Dictionary</span>
                    <select
                      aria-label="기본 사전 경로"
                      value={settings.dictionaryProvider}
                      onChange={(event) => onUpdateSettings({
                        dictionaryProvider: event.target.value as ViewerSettings['dictionaryProvider'],
                      })}
                      className={`app-menu-sheet-action min-h-10 w-full rounded-xl border ${theme.border} px-3 text-xs font-bold outline-none`}
                    >
                      {READER_DICTIONARY_PROVIDERS.map((provider) => (
                        <option key={provider.value} value={provider.value}>{provider.label}</option>
                      ))}
                    </select>
                  </label>

                  <p className="text-xs font-bold leading-relaxed app-menu-secondary">
                    내장 Translator API는 지원되는 데스크톱 브라우저에서만 표시됩니다. 외부 경로는 실행할 때 선택 원문을 새 탭으로 전달합니다.
                  </p>
                </div>
              )}
            </div>
          )}

          {!isFixedLayout && (
            <div className={`overflow-hidden border-t ${theme.border}`}>
              <button
                type="button"
                aria-expanded={showAnnotationPalette}
                onClick={() => setShowAnnotationPalette((current) => !current)}
                className="flex min-h-12 w-full items-center gap-3 px-3 text-left hover:bg-black/5 dark:hover:bg-white/5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-black">형광펜 의미 설정</span>
                  <span className="block text-xs font-bold app-menu-secondary">표시명과 색상별 용도를 정합니다</span>
                </span>
                <ChevronDown size={16} className={`transition-transform ${showAnnotationPalette ? 'rotate-180' : ''}`} />
              </button>

              {showAnnotationPalette && (
                <div className={`space-y-3 border-t ${theme.border} p-3`}>
                  {annotationPalette.map((item) => (
                    <div key={item.id} className="grid grid-cols-[auto_minmax(0,0.8fr)_minmax(0,1.2fr)] items-center gap-2">
                      <span className="size-4 rounded-full" style={{ backgroundColor: getHighlightColor(item.id).color }} />
                      <input
                        key={`${item.id}:${item.label}`}
                        defaultValue={item.label}
                        maxLength={ANNOTATION_PALETTE_LABEL_MAX_LENGTH}
                        aria-label={`${getHighlightColor(item.id).label} 표시명`}
                        onBlur={(event) => onUpdatePaletteItem(item.id, { label: event.target.value })}
                        className={`app-menu-sheet-action min-w-0 rounded-lg border ${theme.border} px-2 py-2 text-xs font-bold outline-none focus:border-accent-500`}
                      />
                      <input
                        value={item.meaning}
                        maxLength={ANNOTATION_PALETTE_MEANING_MAX_LENGTH}
                        aria-label={`${getHighlightColor(item.id).label} 의미`}
                        placeholder="의미"
                        onChange={(event) => onUpdatePaletteItem(item.id, { meaning: event.target.value })}
                        className={`app-menu-sheet-action min-w-0 rounded-lg border ${theme.border} px-2 py-2 text-xs outline-none focus:border-accent-500`}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={onResetPalette}
                    className="flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-[10px] font-bold opacity-55 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/5"
                  >
                    <RotateCcw size={13} /> 기본값으로 되돌리기
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </ReaderModalFrame>
  );
};
