import React, { useEffect } from 'react';
import { Database, HardDrive, ShieldCheck } from 'lucide-react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { GoogleSignInButtonAsset } from './GoogleSignInButtonAsset';
import { MenuSheetHeader } from './MenuSheetHeader';

export type LoginDisclosureMode = 'firebase' | 'drive' | 'drive-reconnect';

interface LoginDisclosureModalProps {
  theme: {
    bg: string;
    text: string;
    border: string;
    secondary: string;
  };
  mode: LoginDisclosureMode;
  themeBackgroundColor: string;
  onClose: () => void;
  onConfirm: () => void;
}

export const LoginDisclosureModal: React.FC<LoginDisclosureModalProps> = ({
  theme,
  mode,
  themeBackgroundColor,
  onClose,
  onConfirm,
}) => {
  useBodyScrollLock();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="app-dialog-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        data-login-disclosure-modal="true"
        data-login-disclosure-mode={mode}
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-disclosure-title"
        className={`app-panel-radius app-menu-material flex max-h-[88dvh] w-full app-dialog-content flex-col overflow-hidden border shadow-2xl ${theme.bg} ${theme.text} ${theme.border}`}
      >
        <MenuSheetHeader
          kind="login-disclosure"
          title={mode === 'drive-reconnect' ? 'Google Drive 로그인이 필요합니다' : '개인정보 처리방침'}
          titleId="login-disclosure-title"
          onClose={onClose}
          closeLabel="로그인 안내 닫기"
          borderClass={theme.border}
          secondaryClass={theme.secondary}
          trailing={(
            <div
              data-login-disclosure-icon="true"
              className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${theme.secondary}`}
            >
              <ShieldCheck size={17} aria-hidden="true" />
            </div>
          )}
        />

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          <button
            type="button"
            data-login-disclosure-confirm="true"
            onClick={onConfirm}
            aria-label={mode === 'firebase' ? 'Google 계정으로 로그인' : 'Google Drive에 로그인'}
            className="mx-auto block h-10 w-[180px] overflow-hidden rounded p-0 leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
          >
            <GoogleSignInButtonAsset backgroundColor={themeBackgroundColor} />
            <span className="sr-only">Sign in with Google</span>
          </button>
          <p className="mt-2 text-center text-xs font-semibold leading-relaxed app-menu-secondary">
            계속하면 아래의 {mode === 'firebase' ? '로그인 정보' : 'Drive 정보'} 처리 내용을 확인하고 동의한 것으로 간주합니다.
          </p>

          <div data-login-disclosure-notice="true" className={`mt-4 border-t pt-4 ${theme.border}`}>
            <h3 className="text-[11px] font-black app-menu-secondary">개인정보 고지사항</h3>

            {mode === 'firebase' && (
              <section className="mt-3">
                <div className="mb-1.5 flex items-center gap-1.5 opacity-70">
                  <Database size={14} aria-hidden="true" />
                  <h4 className="text-[11px] font-black">Firebase 계정 로그인</h4>
                </div>
                <ul className="space-y-1 text-xs font-semibold leading-[1.55] app-menu-secondary">
                  <li>• Google 계정의 고유 식별자, 이메일, 이름과 프로필 사진이 Firebase 인증을 통해 제공될 수 있습니다.</li>
                  <li>• 고유 식별자와 이메일은 계정 구분·표시에 사용하며, 독서 진행률·책갈피·주석·독서 통계를 해당 계정의 Firestore 영역에 동기화합니다.</li>
                  <li>• Google 비밀번호와 도서 원본은 Firebase에 저장하지 않습니다.</li>
                </ul>
              </section>
            )}

            <section className={mode === 'firebase' ? 'mt-4' : 'mt-3'}>
              <div className="mb-1.5 flex items-center gap-1.5 opacity-70">
                <HardDrive size={14} aria-hidden="true" />
                <h4 className="text-[11px] font-black">Google Drive 연결{mode === 'firebase' ? ' (선택)' : ''}</h4>
              </div>
              <ul className="space-y-1 text-xs font-semibold leading-[1.55] app-menu-secondary">
                {mode === 'firebase' && <li>• 로그인 후 클라우드 연결을 선택할 때 별도의 Drive 동의를 요청합니다.</li>}
                <li>• 읽기 권한은 책장 폴더와 도서를 찾고 불러오는 데, 쓰기 권한은 앱이 만들거나 연 파일을 관리하는 데 사용합니다.</li>
                <li>• 숨겨진 앱 데이터에는 책장 폴더 식별 정보만 저장합니다.</li>
                <li>• Drive 접근 토큰은 현재 탭의 세션 저장소와 메모리에만 보관하며 만료·연결 해제 시 제거합니다.</li>
              </ul>
            </section>
          </div>
        </div>

        <footer className={`shrink-0 border-t p-4 ${theme.border}`}>
          <button
            type="button"
            data-login-disclosure-cancel="true"
            onClick={onClose}
            className={`min-h-11 w-full rounded-2xl border px-4 text-sm font-bold transition-colors hover:brightness-110 ${theme.border} ${theme.secondary}`}
          >
            취소
          </button>
        </footer>
      </section>
    </div>
  );
};
