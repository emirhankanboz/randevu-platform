import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { iconSvg, ICON_NAMES, coverFor } from '../../public/js/icons.js';

test('every icon renders an accessible-by-default inline svg without external references', () => {
    assert.ok(ICON_NAMES.length >= 15);
    for (const n of ICON_NAMES) {
        const s = iconSvg(n, 18);
        assert.match(s, /^<svg [^>]*aria-hidden="true"/); assert.match(s, /<\/svg>$/);
        assert.doesNotMatch(s, /href=|url\(|<script|onload/i);
    }
    assert.throws(() => iconSvg('nope'));
});

test('every business category has a placeholder cover (colour + known icon)', () => {
    for (const c of ['berber', 'kuafor', 'guzellik-merkezi', 'tirnak', 'masaj', 'diger', 'unknown']) {
        const { hue, icon } = coverFor(c);
        assert.ok(hue >= 0 && hue <= 360); assert.ok(ICON_NAMES.includes(icon));
    }
});

test('the design adds no external fonts, images or stylesheets', () => {
    const css = fs.readFileSync(new URL('../../public/css/app.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:|@font-face/);
});

test('layout guards: history rows keep the badge under the text; panel tabs fit on phones', () => {
    const css = fs.readFileSync(new URL('../../public/css/app.css', import.meta.url), 'utf8');
    assert.match(css, /details\.fold\.appt-row > summary \.badge \{ grid-column: 2/);
    assert.match(css, /\.tabs a \{ padding: \.45rem \.65rem; font-size: \.88rem/);
    assert.match(css, /main:has\(\.panel\)/);
});
