# DESIGN.md — CMYWlitho

> 어두운 암실 위의 라이트박스. 빛이 필터를 통과하는 순간만 색이 된다.

## 1. Visual Theme & Atmosphere

**Style**: Darkroom Lightbox (Dark Tech 시드 기반, 색은 CMY 필터 자체에서 가져옴)
**Keywords**: 암실, 라이트박스, 감산혼합, 정밀, 공방, 투과광, 계측기
**Tone**: 정밀하고 조용한 도구 — NOT 네온 사이버펑크, NOT 장난감 같은 파스텔
**Feel**: 사진 현상실의 라이트 테이블 위에 필름을 겹쳐 놓고 들여다보는 느낌

**Interaction Tier**: L2 유창한 인터랙션 (도구 페이지이므로 스크롤 연출보다 즉각적 피드백 우선)
**Dependencies**: CSS + IntersectionObserver, three.js (작업대 3D 뷰어 단 1곳)

## 2. Color Palette & Roles

```css
:root {
  /* Backgrounds */
  --bg: #0a0b0e;
  --surface: #121419;
  --surface-alt: #171a20;
  --surface-hover: #1d2129;

  /* Borders */
  --border: rgba(255, 255, 255, 0.08);
  --border-hover: rgba(255, 255, 255, 0.18);

  /* Text */
  --text: #f2f1ec;
  --text-secondary: #a7a9b0;
  --text-tertiary: #6c6f78;

  /* Accent = 백라이트(따뜻한 흰빛) */
  --accent: #fff3dc;
  --accent-hover: #ffffff;
  --accent-ink: #14110a;

  /* Filament roles */
  --cyan: #00b4e6;
  --magenta: #e6007e;
  --yellow: #ffd60a;
  --white: #f4f1e8;

  /* RGB variants */
  --bg-rgb: 10, 11, 14;
  --accent-rgb: 255, 243, 220;
  --cyan-rgb: 0, 180, 230;
  --magenta-rgb: 230, 0, 126;
  --yellow-rgb: 255, 214, 10;

  /* Semantic */
  --success: #3ddc97;
  --error: #ff5c5c;
  --warning: #ffb020;
}
```

**Color Rules:**
- 모든 색은 CSS 변수로만 참조한다. JS(3D 뷰어)는 `getComputedStyle`로 읽는다.
- C/M/Y 색은 필라멘트·레이어를 가리킬 때만 쓴다. 일반 UI 강조는 `--accent`(백라이트 흰빛) 하나.
- 세 색을 동시에 쓰는 곳은 브랜드 마크·히어로 타이틀·레이어 다이어그램뿐.

## 3. Typography Rules

```css
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Noto+Sans+KR:wght@400;500;700&family=JetBrains+Mono:wght@400;500&display=swap');
--font-display: 'Space Grotesk', 'Noto Sans KR', system-ui, sans-serif;
--font-body: 'Noto Sans KR', 'Space Grotesk', system-ui, sans-serif;
--font-mono: 'JetBrains Mono', ui-monospace, 'Cascadia Code', monospace;
```

| Role | Font | Size | Weight | Line Height | Letter Spacing |
|------|------|------|--------|-------------|----------------|
| Hero H1 | Space Grotesk | clamp(3.2rem, 8vw, 6.5rem) | 700 | 0.95 | -0.04em |
| Section H2 | Space Grotesk / Noto Sans KR | clamp(1.8rem, 3.6vw, 2.6rem) | 700 | 1.15 | -0.02em |
| H3 | Noto Sans KR | 1.05rem | 700 | 1.4 | — |
| Body | Noto Sans KR | 15–16px | 400 | 1.75 | 0.02em |
| Label (패널) | Noto Sans KR | 0.8125rem | 500 | 1.4 | 0.02em |
| Eyebrow | JetBrains Mono | 0.75rem | 500 | 1 | 0.18em, uppercase |
| Mono/Value | JetBrains Mono | 0.78rem | 400 | 1.3 | — |

- 숫자 값(파라미터·통계)은 항상 mono + `font-variant-numeric: tabular-nums`.
- **NEVER use**: Arial 단독, Comic Sans, Papyrus, 시스템 기본 serif.

**Text Decoration:** Hero H1의 핵심 단어에만 C→M→Y 그라디언트 흐름(배경 위치 애니메이션). H2·H3는 장식 없음(도구 톤 유지).

## 4. Component Stylings

### Buttons
```css
.btn { display:inline-flex; align-items:center; gap:.5rem; min-height:44px; padding:0 1.1rem;
  border-radius:12px; border:1px solid var(--border); background:var(--surface-alt);
  color:var(--text); font:500 .875rem var(--font-body); cursor:pointer;
  transition:background .2s, border-color .2s, transform .15s; }
.btn:hover { background:var(--surface-hover); border-color:var(--border-hover); }
.btn:active { transform:translateY(1px) scale(.99); }
.btn:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.btn:disabled { opacity:.4; cursor:not-allowed; transform:none; }
.btn--primary { background:var(--accent); color:var(--accent-ink); border-color:transparent;
  box-shadow:0 0 0 0 rgba(var(--accent-rgb), .0); }
.btn--primary:hover { background:var(--accent-hover); box-shadow:0 0 32px rgba(var(--accent-rgb), .35); }
```

### Cards / Panels
```css
.panel { background:var(--surface); border:1px solid var(--border); border-radius:16px; }
.panel:hover { border-color:var(--border-hover); }
.card-spot { position:relative; overflow:hidden; }
.card-spot::before { content:""; position:absolute; inset:0; pointer-events:none; opacity:0;
  background:radial-gradient(420px circle at var(--mx) var(--my), rgba(var(--accent-rgb), .10), transparent 60%);
  transition:opacity .3s; }
.card-spot:hover::before, .card-spot:focus-within::before { opacity:1; }
```

### Navigation
```css
.nav { position:sticky; top:0; z-index:50; height:60px; transition:background .3s, border-color .3s; border-bottom:1px solid transparent; }
.nav.is-scrolled { background:rgba(var(--bg-rgb), .72); backdrop-filter:blur(12px); border-color:var(--border); }
```

### Links
```css
.link { color:var(--text-secondary); background:linear-gradient(currentColor,currentColor) 0 100%/0 1px no-repeat; transition:background-size .25s, color .2s; }
.link:hover, .link:focus-visible { color:var(--text); background-size:100% 1px; }
```

### Tags / Chips (필라멘트 토글)
```css
.chip { min-height:32px; padding:0 .7rem; border-radius:999px; border:1px solid var(--border); font:500 .75rem var(--font-mono); }
.chip[aria-pressed="true"] { border-color:var(--chip-color); color:var(--text); background:rgba(255,255,255,.04); }
.chip:hover { border-color:var(--border-hover); }
.chip:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.chip:disabled { opacity:.35; }
```

### Inputs (range / number / toggle)
- range: 2px 트랙, 14px 썸, 썸 hover 시 halo, focus-visible 시 accent outline.
- number: mono, 우측 정렬, 단위 suffix는 `--text-tertiary`.
- toggle: 36×20 pill, on 상태 `--accent`.

## 5. Layout Principles

- Container: max 1440px (작업대), 1120px (설명 섹션), padding `clamp(16px, 4vw, 40px)`
- Section padding: 96px (모바일 64px), component gap 16–24px, panel 내부 padding 16–20px
- 작업대 그리드:
```css
.studio { display:grid; grid-template-columns: 320px minmax(0,1fr) 340px; gap:16px; }
@media (max-width:1200px){ .studio{ grid-template-columns: 300px minmax(0,1fr); } .studio__side{ grid-column:1 / -1; } }
@media (max-width:820px){ .studio{ grid-template-columns:1fr; } }
```

## 6. Depth & Elevation

| Level | Treatment | Use |
|-------|-----------|-----|
| Flat | border only | 패널, 입력 |
| Subtle | `0 1px 0 rgba(255,255,255,.04) inset` | 패널 헤더 |
| Elevated | `0 20px 60px -20px rgba(0,0,0,.6)` | 뷰어, 팝오버 |
| Glow | `0 0 40px rgba(var(--accent-rgb), .3)` | 기본 CTA, 백라이트 모드 |

## 7. Animation & Interaction

**Motion Philosophy**: 빛이 켜지듯 — opacity/transform/clip-path만 쓰고, 도구 조작에는 지연 없는 피드백.

- Entrance: 히어로 요소 stagger fadeUp (0.7s, 80ms 간격), `cubic-bezier(.2,.7,.2,1)`.
- Scroll: `.reveal` 요소 IntersectionObserver → fadeUp; H2는 clip-path mask reveal.
- Nav: 스크롤 시 `.is-scrolled`.
- Signature:
  1. Hero H1 — CMY 그라디언트 흐름 (background-position 애니메이션)
  2. Hero 배경 — 라이트박스 위 C/M/Y 원 3개가 `mix-blend-mode:multiply`로 겹쳐 R/G/B/K가 생기는 감산혼합 장면, 커서가 백라이트 스폿(rAF 스로틀)
  3. 첫 스크롤 — CYAN · MAGENTA · YELLOW · WHITE 마키 띠 (순수 CSS transform)
  4. 원리 섹션 — 불균등 bento + spotlight 카드
  5. Eyebrow — 로드 시 scramble 텍스트
  6. 기본 CTA — 마그넷 hover (hover 가능한 포인터에서만)
- 3D 뷰어: IntersectionObserver로 화면 밖에서 렌더 정지, 변경 시에만 렌더(on-demand).

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration:.001ms !important; animation-iteration-count:1 !important; transition-duration:.001ms !important; }
  .reveal { opacity:1 !important; transform:none !important; }
  .marquee__track { animation:none !important; }
}
```

## 8. Do's and Don'ts

### Do
- 파라미터마다 단위(mm)와 현재 값을 mono로 표시한다.
- 위험한 조합(픽셀 < 노즐/2, 레이어 > 노즐×0.8 등)은 즉시 경고 문구로 알려준다.
- 무거운 계산은 Web Worker에서, 진행률을 표시한다.
- C/M/Y/W는 항상 같은 순서·같은 색으로 표기한다.
- 키보드만으로 모든 컨트롤을 조작할 수 있게 한다.

### Don't
- ❌ 하드코딩 hex (CSS 변수 외)
- ❌ 움직이는 요소에 `filter: blur()`
- ❌ 14px 초과 `backdrop-filter`
- ❌ WebGL 장면 2개 이상, 또는 화면 밖에서도 계속 렌더
- ❌ 이모지 아이콘 (인라인 SVG만)
- ❌ 스크롤 하이재킹 / Lenis
- ❌ 파라미터 변경마다 메인 스레드를 막는 동기 계산
- ❌ 순백(#fff) 대면적 배경 — 백라이트 장면을 제외하면 어두운 표면 유지
- ❌ 44px 미만 터치 타깃

## 9. Responsive Behavior

| Name | Width | Key Changes |
|------|-------|-------------|
| Desktop | > 1200px | 3열 작업대 (파라미터 / 뷰어 / 비교·내보내기) |
| Tablet | 820–1200px | 2열, 비교·내보내기 패널이 아래로 |
| Mobile | < 820px | 1열, 뷰어 → 파라미터 → 내보내기 순, 네비 링크 숨김 |

**Touch Targets:** 최소 44×44px (칩은 32px 높이 + 6px 간격 허용 영역)
**Collapsing Strategy:** 파라미터 그룹은 `<details>` 아코디언, 모바일에서는 첫 그룹만 열림.
