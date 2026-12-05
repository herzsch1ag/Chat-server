# 우리 채팅방

아이디·비밀번호로 회원가입하고 여러 사람이 실시간으로 대화하는 채팅 사이트예요.

## 기능
- 회원가입 / 로그인 / 로그아웃 (로그인 상태는 30일 동안 유지)
- 채널 만들기, 채널별 대화
- 실시간 메시지, 지금 접속 중인 사람, "입력하고 있어요" 표시
- 내 메시지 삭제
- 휴대폰 화면 지원

## 내 컴퓨터에서 실행하기
1. [Node.js](https://nodejs.org) 22.13 이상을 설치해요.
2. 이 폴더에서 아래 명령을 실행해요.
   ```
   npm install
   npm start
   ```
3. 브라우저에서 http://localhost:3000 을 열어요.

## 인터넷에 올리기 (예: Railway)
1. 이 폴더를 GitHub 저장소에 올려요.
2. https://railway.app 에서 New Project → Deploy from GitHub repo로 저장소를 골라요.
3. **Volume(저장 공간)을 하나 추가하고** `/data` 경로에 연결한 뒤,
   Variables에 `DATA_DIR=/data` 를 넣어요.
   → 이걸 안 하면 다시 배포할 때마다 회원과 메시지가 사라져요.
4. Settings → Networking에서 도메인을 만들면 그 주소로 친구들이 들어올 수 있어요.

Render를 쓸 때도 같아요. Persistent Disk를 붙이고 `DATA_DIR`을 그 경로로 지정하세요.

## 보안 메모
- 비밀번호는 scrypt로 해시해서 저장하고, 원래 비밀번호는 저장하지 않아요.
- 로그인 쿠키는 HttpOnly로 설정돼서 자바스크립트가 읽을 수 없어요. HTTPS에서는 Secure 쿠키로 바뀌어요.
- 로그인/가입 시도는 IP당 15분에 20번, 메시지는 3초에 6개로 제한해요.
- 데이터는 `data/chat.db`(SQLite) 파일 하나에 저장돼요. 이 파일을 복사해 두면 백업이 돼요.
