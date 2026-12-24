'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SkipBack, SkipForward, Pause, Play, RotateCcw } from 'lucide-react';
import { ReaderModalFrame } from './ReaderModalFrame';
import { MenuSheetHeader } from '../MenuSheetHeader';
import type { AutoReadContent } from '../../lib/readerAutoReadContent';
import {
  getAutoReadWordDelay,
  splitAutoReadFocus,
} from '../../lib/readerAutoRead';

type Props = {
  content: AutoReadContent;
  chapter: string;
  theme: { bg: string; text: string; border: string };
  fontFamily: string;
  onClose: (position?: { content: AutoReadContent; index: number }) => void;
  loadNextChapter: (sectionIndex: number) => Promise<AutoReadContent | null>;
  registerClose: (close: (() => void) | null) => void;
};

function AutoReadRange({ label, valueText, min, max, step, value, onChange }: {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const percent = max > min ? (value - min) / (max - min) * 100 : 100;
  return (
    <input type="range" aria-label={label} aria-valuetext={valueText}
      min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))}
      className="auto-read-range block h-8 w-full cursor-pointer"
      style={{ backgroundSize: `${percent}% 3px, 100% 3px` }} />
  );
}

export function ReaderAutoReadModal({ content: initialContent, theme, fontFamily, onClose, loadNextChapter, registerClose }: Props) {
  const [cursor, setCursor] = useState({ content: initialContent, index: initialContent.initialIndex });
  const { content, index } = cursor;
  const [playing, setPlaying] = useState(false);
  const [adjustSpeed, setAdjustSpeed] = useState(false);
  const [wpm, setWpm] = useState(330);
  const [loading, setLoading] = useState(false);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState('');
  const movedRef = useRef(false);
  const generationRef = useRef(0);
  const word = content.words[index]?.text ?? '';
  const focused = splitAutoReadFocus(word);
  const close = useCallback(() => {
    generationRef.current += 1;
    onClose(movedRef.current ? cursor : undefined);
  }, [cursor, onClose]);

  useEffect(() => {
    registerClose(close);
    return () => registerClose(null);
  }, [close, registerClose]);

  const advance = useCallback(async () => {
    if (index < content.words.length - 1) {
      movedRef.current = true;
      setCursor({ content, index: index + 1 });
      return;
    }
    const generation = ++generationRef.current;
    setLoading(true);
    try {
      const next = await loadNextChapter(content.sectionIndex);
      if (generation !== generationRef.current) return;
      if (next) {
        movedRef.current = true;
        setCursor({ content: next, index: 0 });
      } else {
        setPlaying(false);
        setEnded(true);
      }
    } catch {
      if (generation !== generationRef.current) return;
      setPlaying(false);
      setError('다음 장을 불러오지 못했습니다. 다시 재생해 주세요.');
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, [content, index, loadNextChapter]);

  const toggle = useCallback(() => {
    setAdjustSpeed(false);
    if (loading) return;
    setError('');
    if (ended) {
      setCursor({ content: initialContent, index: initialContent.initialIndex });
      setEnded(false);
    }
    setPlaying((value) => !value);
  }, [ended, initialContent, loading]);

  const seek = useCallback((nextIndex: number) => {
    generationRef.current += 1;
    const clampedIndex = Math.max(0, Math.min(content.words.length - 1, nextIndex));
    if (clampedIndex !== index) movedRef.current = true;
    setLoading(false);
    setPlaying(false);
    setEnded(false);
    setError('');
    setCursor({ content, index: clampedIndex });
  }, [content, index]);

  useEffect(() => {
    if (!playing || loading || !word) return;
    const timer = window.setTimeout(() => {
      void advance();
    }, getAutoReadWordDelay(word, wpm));
    return () => window.clearTimeout(timer);
  }, [advance, loading, playing, word, wpm]);

  useEffect(() => {
    const pauseWhenHidden = () => {
      if (document.hidden) {
        generationRef.current += 1;
        setLoading(false);
        setPlaying(false);
      }
    };
    document.addEventListener('visibilitychange', pauseWhenHidden);
    return () => {
      generationRef.current += 1;
      document.removeEventListener('visibilitychange', pauseWhenHidden);
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable="true"]')) return;
      if (event.key === ' ') {
        if (event.target instanceof Element && event.target.closest('button')) return;
        event.preventDefault();
        toggle();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        seek(index + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, seek, toggle]);

  const buttonClass = 'flex size-11 items-center justify-center rounded-full hover:bg-current/5 disabled:opacity-30';
  return (
    <ReaderModalFrame theme={theme} onClose={close} placement="center" size="compact" ariaLabel="자동읽기" className="max-h-[calc(100dvh-2rem)] overflow-y-auto font-sans">
      <div data-reader-auto-read="true" data-auto-read-index={index} data-auto-read-section={content.sectionIndex} data-auto-read-playing={playing}>
        <MenuSheetHeader
          title="자동읽기"
          onClose={close}
          borderClass={theme.border}
          trailing={<span className="pr-1 text-xs tabular-nums opacity-65">{index + 1} / {content.words.length} 단어</span>}
        />

        <div tabIndex={0} data-auto-read-stage="true" aria-label="자동읽기 본문" className="relative flex min-h-44 items-center justify-center overflow-hidden px-4 py-4 outline-none sm:min-h-52" style={{ fontFamily }}>
          <div data-auto-read-word="true" className="w-full text-center text-[clamp(2.1rem,8.4vw,2.8rem)] leading-snug [overflow-wrap:anywhere]" aria-label={word}>
            <span className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-baseline">
              <span className="text-right">{focused.before}</span><span className="text-accent-500">{focused.focus}</span><span className="text-left">{focused.after}</span>
            </span>
          </div>
        </div>

        <div className="px-5 pb-4 text-xs tabular-nums">
          {error && <p role="alert" className="text-center text-accent-500">{error}</p>}
          {adjustSpeed ? (
            <div className="flex items-center gap-3 text-accent-500">
              <span>60</span>
              <AutoReadRange label="자동읽기 속도" valueText={`${wpm} WPM`}
                min={60} max={1000} step={10} value={wpm} onChange={setWpm} />
              <span>1000</span>
            </div>
          ) : (
            <AutoReadRange label="자동읽기 위치" valueText={`${index + 1}/${content.words.length} 단어`}
              min={0} max={Math.max(0, content.words.length - 1)} value={index} onChange={seek} />
          )}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center">
            <button type="button" className={`${buttonClass} -ml-2 opacity-70`} onClick={() => seek(0)} aria-label="자동읽기 장 처음으로"><RotateCcw size={18} /></button>
            <div className="flex items-center gap-1 sm:gap-3">
              <button type="button" className={buttonClass} disabled={index === 0 || loading} onClick={() => seek(index - 1)} aria-label="이전 단어"><SkipBack size={19} fill="currentColor" /></button>
              <button type="button" className={`${buttonClass} size-14`} disabled={loading} onClick={toggle} aria-label={playing ? '자동읽기 일시정지' : '자동읽기 재생'}>
                {playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" />}
              </button>
              <button type="button" className={buttonClass} disabled={loading || ended} onClick={() => { setPlaying(false); void advance(); }} aria-label="다음 단어"><SkipForward size={19} fill="currentColor" /></button>
            </div>
            <button type="button" aria-pressed={adjustSpeed} aria-label={`속도 조절 ${wpm} WPM`}
              className="reader-choice -mr-2 flex min-h-11 min-w-11 flex-col items-center justify-center justify-self-end rounded-xl leading-tight"
              onClick={() => setAdjustSpeed(value => !value)}>
              <span className="text-sm font-semibold">{wpm}</span><span className="text-[10px]">WPM</span>
            </button>
          </div>
        </div>
      </div>
    </ReaderModalFrame>
  );
}
