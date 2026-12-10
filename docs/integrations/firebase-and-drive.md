# Firebase·Google Drive 연동

## 계정과 데이터 경계

Firebase Google 로그인은 앱의 사용자 UID를 정합니다. 진행률·수동 책갈피·주석·팔레트·독서 통계는 이 UID로 동기화합니다. Drive OAuth는 서재 파일 접근용 별도 연결이며 Firebase 계정과 같을 필요가 없습니다. Drive 연결 수명이 바뀌어도 Firebase 동기화의 listener/outbox/conflict를 초기화하지 않습니다.

본문·표지·압축 검사 캐시는 계정과 무관한 브라우저 프로필 공용입니다. 게스트 읽기는 guest owner를 사용하며 다른 계정의 대기 이벤트를 새 UID로 보내지 않습니다. owner 경계의 기준은 [ownerIdentity.ts](../../src/lib/ownerIdentity.ts), `ownerRuntime`, [contentNamespace.test.mjs](../../tests/contentNamespace.test.mjs)입니다. 저장소 보존과 복구는 [운영 가이드](../operations/deployment-and-recovery.md)에 있습니다.

## Firebase 로그인 설정

클라이언트는 `signInWithRedirect`와 `useAuthBootstrap`을 사용합니다. 운영 주소와 OAuth 콜백을 등록한 고정 Vercel 프리뷰 브랜치 주소에서는 앱과 같은 호스트의 Firebase 인증 경로로 이동합니다. [next.config.ts](../../next.config.ts)는 `VERCEL_BRANCH_URL`이 등록된 프리뷰 주소와 일치할 때만 이 설정을 빌드에 반영합니다. 개별 배포 URL과 `WEB_READER_TAILSCALE_DEV_HOST`로 접속한 개발 서버는 Firebase Hosting 인증 주소로 팝업을 엽니다. 앱의 접속 호스트는 Firebase 승인 도메인에 등록해야 합니다. 공개 설정 변수는 [개발 가이드](../development/setup-and-checks.md)에 있습니다.

- `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`에 실제 앱 접속 host를 사용합니다. Firebase Console의 Authorized domains에 그 host를 등록합니다.
- Google Cloud 웹 OAuth 클라이언트에 `https://<앱-host>/__/auth/handler`를 redirect URI로 등록합니다.
- [next.config.ts](../../next.config.ts)는 `/__/auth/*`, `/__/firebase/*`를 `${NEXT_PUBLIC_FIREBASE_PROJECT_ID}.firebaseapp.com`으로 프록시합니다. 같은 origin의 Firebase helper를 사용하는 조건이며 단순 302 대체로 처리하지 않습니다.
- 배포/PWA에서 helper 응답·쿠키·redirect 복귀를 확인합니다. Service Worker가 인증 경로를 캐싱하지 않아야 합니다.

팝업 인증 결과는 메모리 전용 Firebase Auth에 먼저 들어갑니다. 취소되거나 다른 시도로 바뀐 결과는 앱 계정에 적용하지 않습니다. 이미 열린 Google 팝업은 별도로 닫을 수 있습니다. 같은 창에서 로그인하면 현재 탭에 복귀 주소를 보관하고, 돌아오면 Firebase가 계정을 확인하고 해당 계정 또는 게스트의 로컬 서재를 준비할 때까지 입력을 막습니다. 완료하면 로그인 전의 마이페이지 탭이나 작품 상세로 돌아갑니다. 계정이 확정되기 전에 앱에서 취소하면 현재 탭을 다시 열고, 해당 탭에서 늦게 돌아온 redirect 로그인 결과는 다음 로그인 시도 전까지 거부합니다.

로그아웃은 대기 중인 로컬 저장 완료 → UI 준비 → Firebase `signOut` 성공 → 로컬 연결 상태 정리 순서입니다. 성공 뒤 게스트 서재를 불러올 때 [기기에서 이어 읽을 위치](../SPEC/reader-and-progress.md#읽기와-시작-위치)를 보존합니다. 실패하면 같은 계정을 새 소유자 세대로 활성화해 진행률 송수신과 통계 동기화를 다시 시작합니다. 이전 세대의 비동기 응답은 폐기합니다. 계정 전환이 저장된 기기 도서를 지우는 작업을 뜻하지 않습니다. 실제 PWA/WebView sign-out/sign-in 수용 확인은 [TODO](../TODO.md)에 있습니다.

## Drive OAuth와 수명

OAuth 동의 화면에 `drive.file`, `drive.readonly`, `drive.appdata`를 등록하고 Drive API를 활성화합니다. Google Cloud 클라이언트의 redirect URI에는 앱의 origin+pathname(루트 배포 예: `https://<앱-host>/`)을 등록합니다. `drive.readonly`의 제한된 범위와 공개 서비스의 Google 검증 조건도 확인합니다.

`useDriveOAuthRedirect`는 같은 창에서 Google 계정 선택 페이지로 이동해 access token을 요청합니다. 최초 연결·만료/401 뒤 재연결 모두 이 redirect 경로를 사용합니다. callback의 state를 검증한 뒤 인증 정보가 들어간 hash를 복귀 주소로 교체합니다. 현재 계정의 로컬 서재가 준비되면 Drive 연결 전의 마이페이지 탭이나 작품 상세로 돌아갑니다. Drive 목록은 백그라운드에서 불러오며 열린 화면과 리더를 유지합니다. 마지막으로 읽던 책이 Drive에만 있으면 목록을 확인한 뒤 자동으로 엽니다.

Drive 연결은 Google이 콜백으로 반환한 권한에 위 세 범위가 모두 포함되어야 완료됩니다. 일부 권한만 허용하면 화면을 복원하고 **권한 다시 요청**을 표시합니다. 이 버튼을 선택하면 Google 동의 화면을 다시 엽니다. **나중에**를 선택하면 앱을 계속 사용할 수 있습니다. 기존 연결에서 업로드가 권한 오류로 실패하면 클라우드 연결만 해제한 뒤 같은 Drive 계정으로 다시 연결해 권한을 확인합니다.

access token·만료 시각·session ID는 메모리와 현재 탭의 `sessionStorage`(`google_drive_session_v2`)에만 저장합니다. 같은 탭 새로고침에서는 유효한 token을 복원하지만 탭 종료·만료 후에는 다시 연결해야 합니다. token을 localStorage/IndexedDB에 저장하지 않습니다.

OAuth **state**와 복귀 주소는 `google_drive_oauth_state_v2`의 session 값과 PWA 재진입을 위한 localStorage의 `google_drive_oauth_pending_states_v1`에 함께 저장합니다. 공유 저장소에는 10분 이내의 state를 최대 4건 보관합니다. callback에서 해당 state를 소비하고 연결 해제·로그아웃 때도 정리합니다.

해제 시 원격 token revoke를 제한된 시간 동안 시도하고 실패해도 로컬 해제를 끝냅니다. token 교체·만료·401은 세션별 Drive 요청/cache를 무효화합니다. 확인된 로컬 파일과 Firebase 상태는 계속 사용할 수 있습니다.

## 폴더·파일 API

Drive v3의 `files`, `about`과 resumable upload를 사용합니다. 앱은 확정된 `web viewer` 폴더의 직접 자식만 목록에 표시합니다. 계정별 폴더 ID는 숨겨진 appData의 `twreader-library.json` registry로 재사용합니다. registry가 없는 계정에 같은 이름의 폴더가 여러 개 있으면 임의 선택하지 않고 충돌 오류를 반환합니다.

Drive 웹에서 직접 추가한 지원 파일도 읽기 목록에 나타날 수 있습니다. 앱이 만든 파일이 아니면 `drive.file` 삭제 권한이 부족할 수 있으므로 403을 로그인 만료로 바꾸지 않습니다. 삭제의 로컬 보존 순서는 [서재 사양](../SPEC/library-and-files.md#캐시삭제-계약)에 있습니다.

Drive 계정 식별·목록·폴더·registry 조회의 요청 기한에는 응답 본문 읽기까지 포함합니다. 네트워크 취소, pagination과 upload retry는 [googleDrive.ts](../../src/lib/googleDrive.ts), [driveUpload.ts](../../src/lib/driveUpload.ts)를 기준으로 합니다. 서재 갱신에는 전체 요청 기한이 있으며, 시작 시점의 로그인 세대와 Drive 세션이 모두 유지되는 동안만 반영합니다.

일반 업로드가 확인된 서재 폴더를 찾지 못하면 서버에 폴더 결정을 요청합니다. 서버는 Drive의 `permissionId`로 공유 가져오기와 동일한 작업권을 얻고, Google에서 받은 폴더 ID를 생성 전에 관리자 전용 `driveLibraryFolderCoordinationV1`에 기록합니다. 폴더 생성 응답이나 registry 쓰기가 실패한 뒤에도 같은 ID를 확인해 이어갑니다. 기존 폴더를 확인한 일반 업로드는 Drive에서 직접 처리합니다. 이 요청은 Google Drive 토큰을 사용하며 Firebase 사용자 로그인이나 도서 본문 전송이 필요하지 않습니다. Firebase Admin 설정을 자동 감지하기 어려운 배포는 `WEB_READER_DRIVE_FOLDER_COORDINATION=1`로 조정을 켤 수 있습니다. 조정 기능을 구성하지 않은 독립 설치에서는 가능한 경우 같은 브라우저의 탭끼리 Web Locks로 폴더 생성을 조정합니다.

## 초대 계정의 공유 폴더 가져오기

앱에 로그인한 뒤 연결한 Google Drive 계정에 지정 폴더를 읽을 권한이 있으면 도서 상세의 위시리스트 하트 왼쪽에 가져오기 버튼이 표시됩니다. 같은 상세 화면에서 Drive 세션이 만료되면 버튼을 눌러 Google Drive 로그인 창을 열 수 있습니다. 서버는 새 Drive 세션과 검색·복사 요청의 폴더 권한을 확인합니다. 공유 폴더의 일반 액세스를 **제한됨**으로 설정하고 Google Drive에서 사용자를 초대하거나 권한을 회수합니다. 기존 서재 OAuth의 `drive.readonly`, `drive.file`, `drive.appdata`를 재사용합니다.

서버는 현재 작품 제목으로 Drive 후보를 찾고 각 파일의 상위 폴더를 따라가며 지정 폴더의 하위인지 확인합니다. Google Picker에는 일치한 원본 파일 ID를 전달하고 공유 폴더 ID는 서버에 둡니다. 후보가 많아서 조회 한도에 도달하면 검색어를 좁힐 수 있습니다. 선택할 때 Picker가 기존 `drive.file` 범위에 그 파일의 개별 접근 권한을 부여합니다. [Google Picker](https://developers.google.com/workspace/drive/picker/guides/web-picker)

복사 요청마다 서버에서 소속 폴더와 `canCopy`를 확인한 뒤 연결 계정이 소유한 비공개 `web viewer`에 Drive `files.copy`를 요청합니다. 앱의 기존 서재 폴더 결정 로직을 사용하며 폴더가 없으면 만듭니다. 가져오는 동안 본문은 Drive 내부에서만 이동합니다. 서버는 브라우저가 요청별로 보낸 Drive 토큰으로 Google API를 호출합니다. 서버에 토큰을 저장하지 않습니다. 승인된 사용자가 Drive에서 만든 사본은 원본 권한을 회수한 후에도 남습니다.

계정별 복사를 직렬화하고, 복사할 때마다 최신 서재 폴더 설정을 확인합니다. 서버가 Google에서 사전에 발급한 사본 ID를 10분 동안 재사용하며 이 기간에 같은 원본의 대상 폴더가 변경되면 복사를 중단합니다. 응답 유실로 재시도할 때 Drive가 동일 ID에 409를 반환하면 서버는 사본의 위치와 권한을 확인합니다. Drive의 일시적인 오류로 공유 폴더 확인이 실패하면 다시 확인할 수 있습니다. 여러 파일을 선택했을 때 개별 원본의 확인에 일시 오류가 나면 검증을 마친 원본부터 복사하고, 성공한 파일과 복사를 확인하지 못한 파일의 수를 표시합니다. 관리자 전용 `sharedDriveImportLocksV1`의 계정별 문서에는 토큰 없이 복사 잠금과 최근 사본 ID를 보관합니다. `expiresAt`으로 만료 문서를 정리할 수 있습니다.

서재 OAuth 클라이언트와 같은 Google Cloud 프로젝트에서 Google Picker API를 활성화합니다. 기능을 활성화할 배포의 origin을 허용하는 웹사이트 제한과 Picker API 제한을 붙인 브라우저 키를 사용합니다. 다음 환경변수는 각 배포 환경에 설정합니다.

- `WEB_READER_SHARED_DRIVE_FOLDER_ID`에 폴더 ID
- `WEB_READER_SHARED_DRIVE_PICKER_KEY`에 Picker 브라우저 키
- `WEB_READER_SHARED_DRIVE_PICKER_APP_ID`에 동일 Google Cloud 프로젝트 번호

## Firestore 경로와 Rules

내부 앱 ID는 [appIdentity.ts](../../src/lib/appIdentity.ts)의 `APP_ID`입니다. Firebase 웹 앱 ID 설정과 혼동하지 않습니다. 현재 계정 경로는 `artifacts/{APP_ID}/users/{uid}/libraries/local/` 아래입니다.

| 데이터 | 경로·계약의 코드 기준 |
| --- | --- |
| 진행률·수동 책갈피·receipt | [progressV2Schema.ts](../../src/lib/progressV2Schema.ts)의 `getFirebaseSyncHistoryPath`, `readingHistoryV2`와 하위 컬렉션 |
| 주석·aggregate·삭제 marker | [annotationSyncSchema.ts](../../src/lib/annotationSyncSchema.ts)의 `getFirebaseAnnotationSyncPath`, `annotationSyncV1` |
| 팔레트 | 같은 schema의 `getFirebaseAnnotationPalettePath`, `annotationSettingsV1/palette` |
| 통계 세션 | [readingStatisticsSync.ts](../../src/lib/readingStatisticsSync.ts)의 기존 세션별 `readingStatsV1` 및 [readingStatisticsDaySync.ts](../../src/lib/readingStatisticsDaySync.ts)의 기기·독서일별 `readingStatsDaysV2`. 쓰기 모드와 이전 버전 호환은 [전환 절차](../operations/deployment-and-recovery.md#통계-원본-일-문서-전환)를 따릅니다. |

[firestore.rules](../../firestore.rules), [firestore.indexes.json](../../firestore.indexes.json), [firebase.json](../../firebase.json)이 소유권·schema·index·배포 대상의 기준입니다. 과거 v1/이전 library 경로의 정리 여부는 별도 운영 확인이 필요합니다. 실패는 retry 가능한 전송, schema/권한 실패, revision 충돌을 구분하며 receipt/tombstone 보존 계약을 유지합니다.

주요 검증은 `test:drive`, `test:storage`, `test:rules`입니다. emulator 통과와 실제 production Rules/동기화 확인은 [개발 가이드](../development/setup-and-checks.md#완료-증거)처럼 구분합니다.
