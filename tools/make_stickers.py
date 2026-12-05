"""스티커 SVG 만들기: '모찌싹' — 머리에 새싹이 난 동그란 떡 캐릭터.
실행: python3 tools/make_stickers.py  →  public/stickers/*.svg, stickers.json 생성
"""
import json, os

OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'stickers')
os.makedirs(OUT, exist_ok=True)
INK = '#3b2f2f'

def eyes(kind):
    if kind == 'dot':
        return f'<circle cx="78" cy="108" r="7" fill="{INK}"/><circle cx="122" cy="108" r="7" fill="{INK}"/><circle cx="80" cy="105" r="2.2" fill="#fff"/><circle cx="124" cy="105" r="2.2" fill="#fff"/>'
    if kind == 'happy':
        return f'<path d="M68 110q10-12 20 0M112 110q10-12 20 0" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>'
    if kind == 'laugh':
        return f'<path d="M68 100l16 8-16 8M132 100l-16 8 16 8" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'
    if kind == 'sleep':
        return f'<path d="M68 106q10 10 20 0M112 106q10 10 20 0" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>'
    if kind == 'sad':
        return (f'<circle cx="78" cy="110" r="7" fill="{INK}"/><circle cx="122" cy="110" r="7" fill="{INK}"/>'
                f'<path d="M66 96l18-6M134 96l-18-6" stroke="{INK}" stroke-width="4.5" stroke-linecap="round"/>')
    if kind == 'angry':
        return (f'<circle cx="80" cy="112" r="6.5" fill="{INK}"/><circle cx="120" cy="112" r="6.5" fill="{INK}"/>'
                f'<path d="M66 94l20 9M134 94l-20 9" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>')
    if kind == 'teary':
        return (f'<circle cx="78" cy="108" r="9" fill="{INK}"/><circle cx="122" cy="108" r="9" fill="{INK}"/>'
                '<circle cx="81" cy="104" r="3.2" fill="#fff"/><circle cx="125" cy="104" r="3.2" fill="#fff"/>'
                '<path d="M74 118q-4 14 0 24M126 118q4 14 0 24" fill="none" stroke="#6cc3ff" stroke-width="6" stroke-linecap="round"/>')
    if kind == 'heart':
        h = lambda x: f'<path transform="translate({x} 100)" d="M0 6c-4-8-16-6-14 3 1 6 9 11 14 15 5-4 13-9 14-15 2-9-10-11-14-3z" fill="#ff4d6d"/>'
        return h(78) + h(122)
    if kind == 'star':
        s = lambda x: f'<path transform="translate({x} 108) scale(1.1)" d="M0-11l3.2 6.6 7.3 1-5.3 5.1 1.3 7.3L0 5.6-6.5 9l1.3-7.3-5.3-5.1 7.3-1z" fill="#ffb400" stroke="{INK}" stroke-width="2" stroke-linejoin="round"/>'
        return s(78) + s(122)
    if kind == 'fire':
        return (f'<circle cx="78" cy="110" r="7" fill="{INK}"/><circle cx="122" cy="110" r="7" fill="{INK}"/>'
                f'<path d="M64 92l22 8M136 92l-22 8" stroke="{INK}" stroke-width="6" stroke-linecap="round"/>')
    raise ValueError(kind)

def mouth(kind):
    if kind == 'smile':
        return f'<path d="M90 126q10 10 20 0" fill="none" stroke="{INK}" stroke-width="4.5" stroke-linecap="round"/>'
    if kind == 'open':
        return f'<path d="M86 124h28q-2 18-14 18t-14-18z" fill="#c8434f" stroke="{INK}" stroke-width="4" stroke-linejoin="round"/><path d="M93 136q7-5 14 0" fill="#ff8a8a"/>'
    if kind == 'big':
        return f'<path d="M80 122h40q-2 26-20 26t-20-26z" fill="#c8434f" stroke="{INK}" stroke-width="4" stroke-linejoin="round"/><path d="M90 140q10-7 20 0" fill="#ff8a8a"/>'
    if kind == 'o':
        return f'<ellipse cx="100" cy="132" rx="6" ry="8" fill="#c8434f" stroke="{INK}" stroke-width="4"/>'
    if kind == 'frown':
        return f'<path d="M90 136q10-10 20 0" fill="none" stroke="{INK}" stroke-width="4.5" stroke-linecap="round"/>'
    if kind == 'wavy':
        return f'<path d="M86 134q4-6 7 0t7 0 7 0 7 0" fill="none" stroke="{INK}" stroke-width="4" stroke-linecap="round"/>'
    if kind == 'small':
        return f'<path d="M95 130h10" stroke="{INK}" stroke-width="4.5" stroke-linecap="round"/>'
    raise ValueError(kind)

def extra(kind):
    if kind == 'wave':
        return (f'<path d="M160 104q22-10 18-34" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>'
                f'<ellipse cx="176" cy="62" rx="12" ry="11" fill="#fff6ea" stroke="{INK}" stroke-width="5"/>'
                f'<path d="M190 48q8 6 6 16M196 38q12 10 9 26" fill="none" stroke="{INK}" stroke-width="3.5" stroke-linecap="round"/>')
    if kind == 'sparkle':
        sp = lambda x, y, s: f'<path transform="translate({x} {y}) scale({s})" d="M0-12q2 10 12 12-10 2-12 12-2-10-12-12 10-2 12-12z" fill="#ffd23f"/>'
        return sp(36, 60, 1.2) + sp(168, 58, 1) + sp(176, 150, .8)
    if kind == 'joy':
        return '<path d="M60 116q-12 6-14 20M140 116q12 6 14 20" fill="none" stroke="#6cc3ff" stroke-width="6" stroke-linecap="round"/>'
    if kind == 'hearts':
        h = lambda x, y, s: f'<path transform="translate({x} {y}) scale({s})" d="M0 6c-4-8-16-6-14 3 1 6 9 11 14 15 5-4 13-9 14-15 2-9-10-11-14-3z" fill="#ff4d6d"/>'
        return h(38, 62, 1.3) + h(168, 52, 1.6) + h(172, 140, 1)
    if kind == 'sweat':
        return '<path d="M150 70q8 12 4 20a7 7 0 0 1-12-6q2-8 8-14z" fill="#6cc3ff" stroke="#3b8fd6" stroke-width="2"/>'
    if kind == 'anger':
        return '<g transform="translate(160 66)" stroke="#e5484d" stroke-width="5" stroke-linecap="round" fill="none"><path d="M-10-4q6 0 6-6M10-4q-6 0-6-6M-10 4q6 0 6 6M10 4q-6 0-6 6"/></g>'
    if kind == 'confetti':
        cols = ['#ff4d6d', '#ffb400', '#06c755', '#2f80ed', '#bb6bd9']
        pts = [(30, 50), (52, 30), (150, 28), (176, 54), (24, 150), (180, 160), (40, 98), (172, 104)]
        return ''.join(f'<rect x="{x}" y="{y}" width="9" height="14" rx="2" fill="{cols[i % 5]}" transform="rotate({i * 37} {x} {y})"/>' for i, (x, y) in enumerate(pts))
    if kind == 'question':
        return f'<text x="164" y="80" font-size="44" font-weight="800" fill="#2f80ed" stroke="{INK}" stroke-width="2" font-family="Arial,sans-serif">?</text>'
    if kind == 'zzz':
        return (f'<text x="140" y="70" font-size="22" font-weight="800" fill="#7a8cff" font-family="Arial,sans-serif">z</text>'
                f'<text x="156" y="52" font-size="28" font-weight="800" fill="#7a8cff" font-family="Arial,sans-serif">z</text>'
                f'<text x="174" y="30" font-size="34" font-weight="800" fill="#7a8cff" font-family="Arial,sans-serif">Z</text>')
    if kind == 'flame':
        return '<path d="M160 96q-14-16 0-40 4 12 12 14 2-14 10-22 12 22 0 48-10 8-22 0z" fill="#ff7a1a" stroke="#c94a00" stroke-width="3" stroke-linejoin="round"/>'
    if kind == 'none':
        return ''
    raise ValueError(kind)

def sticker(e, m, x, caption, cap_color, cheeks='#ffb3b3', body='#fff6ea'):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
<ellipse cx="100" cy="176" rx="62" ry="9" fill="#000" opacity=".12"/>
<path d="M100 58q-2-18-14-26 16-2 18 18M101 58q4-22 22-26-4 20-20 26" fill="#5ccf6f" stroke="{INK}" stroke-width="4" stroke-linejoin="round"/>
<path d="M100 58c44 0 70 30 70 64 0 32-26 50-70 50s-70-18-70-50c0-34 26-64 70-64z" fill="{body}" stroke="{INK}" stroke-width="5"/>
<path d="M56 84q14-16 34-20" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".9"/>
<ellipse cx="62" cy="128" rx="11" ry="7" fill="{cheeks}" opacity=".85"/><ellipse cx="138" cy="128" rx="11" ry="7" fill="{cheeks}" opacity=".85"/>
{eyes(e)}{mouth(m)}{extra(x)}
<g transform="rotate(-6 46 30)"><rect x="6" y="10" width="{24 + 19 * len(caption)}" height="38" rx="19" fill="{cap_color}" stroke="{INK}" stroke-width="4"/>
<text x="{18 + (24 + 19 * len(caption) - 24) / 2}" y="37" text-anchor="middle" font-size="21" font-weight="800" fill="#fff" font-family="'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif">{caption}</text></g>
</svg>'''

SET = [
    ('hello',    '안녕',   'dot',   'open',  'wave',     '안녕!',  '#06c755'),
    ('good',     '좋아',   'happy', 'big',   'sparkle',  '좋아!',  '#ffb400'),
    ('lol',      'ㅋㅋㅋ', 'laugh', 'big',   'joy',      'ㅋㅋㅋ', '#2f80ed'),
    ('thanks',   '고마워', 'happy', 'smile', 'hearts',   '고마워', '#ff6b8b'),
    ('sorry',    '미안해', 'sad',   'small', 'sweat',    '미안해', '#8a94a6'),
    ('angry',    '흥',     'angry', 'frown', 'anger',    '흥!',    '#e5484d'),
    ('sad',      '슬퍼',   'teary', 'wavy',  'none',     '슬퍼…',  '#5b8def'),
    ('congrats', '축하해', 'star',  'big',   'confetti', '축하해!', '#bb6bd9'),
    ('love',     '사랑해', 'heart', 'smile', 'hearts',   '사랑해', '#ff4d6d'),
    ('what',     '응?',    'dot',   'o',     'question', '응?',    '#2d9cdb'),
    ('night',    '잘 자',  'sleep', 'small', 'zzz',      '잘 자',  '#5c5fd6'),
    ('fighting', '파이팅', 'fire',  'open',  'flame',    '파이팅!', '#ff7a1a'),
]

index = []
for sid, label, e, m, x, cap, col in SET:
    body = '#ffe8ee' if sid in ('love', 'thanks') else '#e9f1ff' if sid in ('sad', 'night') else '#fff6ea'
    with open(os.path.join(OUT, sid + '.svg'), 'w', encoding='utf-8') as f:
        f.write(sticker(e, m, x, cap, col, body=body))
    index.append({'id': sid, 'label': label})
with open(os.path.join(OUT, 'stickers.json'), 'w', encoding='utf-8') as f:
    json.dump(index, f, ensure_ascii=False, indent=1)
print('stickers:', len(index))
